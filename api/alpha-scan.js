const SUPABASE_URL = (process.env.SUPABASE_URL || "https://ipfovjhslrquheuyabsg.supabase.co").replace(/\/$/, "");
const SERVICE_KEY = process.env.SUPABASE_SECRET_KEY || "";
const ANON_KEY = process.env.SUPABASE_ANON_KEY || "";

function send(res, status, body) {
  return res.status(status).json(body);
}

module.exports = async function alphaScan(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET" && req.query?.mode === "track-record") {
    if (!SERVICE_KEY) return send(res, 503, { ok: false, error: "Track record service configuration missing" });
    const serviceHeaders = {
      apikey: SERVICE_KEY,
      ...(SERVICE_KEY.startsWith("sb_secret_") ? {} : { Authorization: "Bearer " + SERVICE_KEY })
    };
    try {
      const query = new URLSearchParams({
        select: "symbol,direction,entry,target_1,target_2,status,target_1_hit_at,target_2_hit_at,stop_loss_hit_at,created_at",
        market: "eq.crypto",
        strategy_version: "eq.alpha_current",
        symbol: "in.(BTCUSDT,ETHUSDT,XRPUSDT,SOLUSDT,BNBUSDT)",
        or: "(target_1_hit_at.not.is.null,target_2_hit_at.not.is.null)",
        order: "target_2_hit_at.desc.nullslast,target_1_hit_at.desc.nullslast",
        limit: "100"
      });
      const response = await fetch(SUPABASE_URL + "/rest/v1/alpha_market_scan_candidates?" + query.toString(), {
        headers: serviceHeaders,
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) throw new Error("Track record query failed HTTP " + response.status);
      const rows = await response.json();
      const trades = rows.filter(row => row.target_1_hit_at || row.target_2_hit_at).map(row => {
        const tp2 = Boolean(row.target_2_hit_at);
        const laterSl = row.status === "stop_loss_hit" && Boolean(row.stop_loss_hit_at);
        return {
          date: row.target_2_hit_at || row.target_1_hit_at,
          symbol: row.symbol,
          direction: row.direction,
          entry: Number(row.entry),
          exit: Number(tp2 ? row.target_2 : row.target_1),
          result: tp2 ? (laterSl ? "TP2 HIT · SL later" : "TP2 HIT") : (laterSl ? "TP1 HIT · SL later" : "TP1 HIT")
        };
      });
      return send(res, 200, { ok: true, count: trades.length, trades });
    } catch (error) {
      console.error("Track record load failed:", error.message);
      return send(res, 502, { ok: false, error: "Track record is temporarily unavailable." });
    }
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return send(res, 405, { ok: false, error: "POST required" });
  }
  if (!SERVICE_KEY || !ANON_KEY) {
    return send(res, 503, { ok: false, error: "Scanner service configuration missing" });
  }
  const authorization = String(req.headers.authorization || "");
  if (!authorization.startsWith("Bearer ")) {
    return send(res, 401, { ok: false, error: "Please log in before running Alpha analysis." });
  }
  try {
    const verified = await fetch(SUPABASE_URL + "/auth/v1/user", {
      headers: { apikey: ANON_KEY, Authorization: authorization },
      signal: AbortSignal.timeout(10000)
    });
    if (!verified.ok) return send(res, 401, { ok: false, error: "Your session expired. Please log in again." });

    const serviceHeaders = {
      apikey: SERVICE_KEY,
      ...(SERVICE_KEY.startsWith("sb_secret_") ? {} : { Authorization: "Bearer " + SERVICE_KEY }),
      "Content-Type": "application/json"
    };
    const keyResponse = await fetch(SUPABASE_URL + "/rest/v1/rpc/alpha_get_scan_key", {
      method: "POST",
      headers: serviceHeaders,
      body: "{}",
      signal: AbortSignal.timeout(10000)
    });
    if (!keyResponse.ok) throw new Error("Could not authorize the Alpha scanner.");
    const scanKey = String(await keyResponse.json() || "");
    if (!scanKey) throw new Error("Alpha scanner key is not configured.");

    const scanResponse = await fetch(SUPABASE_URL + "/functions/v1/alpha-global-market-scanner", {
      method: "POST",
      headers: {
        apikey: ANON_KEY,
        Authorization: authorization,
        "Content-Type": "application/json",
        "x-scan-key": scanKey
      },
      body: JSON.stringify({ market: "crypto", trigger: "website" }),
      signal: AbortSignal.timeout(120000)
    });
    const result = await scanResponse.json().catch(() => ({}));
    if (!scanResponse.ok && scanResponse.status !== 207) {
      return send(res, scanResponse.status >= 500 ? 502 : scanResponse.status, {
        ok: false,
        error: result.error || "Alpha scanner could not complete the analysis."
      });
    }
    const market = Array.isArray(result.markets) ? result.markets.find(x => x.market === "CRYPTO") : null;
    if (!market || !market.runId) throw new Error("Scanner did not return a saved scan run.");

    const fields = "symbol,direction,entry_timeframe,signal_time,entry,stop_loss,target_1,target_2,status,details";
    const candidateResponse = await fetch(
      SUPABASE_URL + "/rest/v1/alpha_market_scan_candidates?select=" + fields +
      "&scan_run_id=eq." + encodeURIComponent(market.runId) + "&order=signal_time.desc",
      { headers: serviceHeaders, signal: AbortSignal.timeout(15000) }
    );
    if (!candidateResponse.ok) throw new Error("Could not load the saved Alpha scan results.");
    const candidates = await candidateResponse.json();
    const pairs = ["BTCUSDT", "ETHUSDT", "XRPUSDT", "SOLUSDT", "BNBUSDT"];
    const results = pairs.map(symbol => {
      const found = candidates.find(x => x.symbol === symbol);
      return found ? {
        symbol,
        status: found.details?.status || found.direction,
        setupScore: Number(found.details?.setupScore || 0),
        setupType: found.details?.setupType || "CONFIRMED",
        entryTF: found.entry_timeframe,
        signalTime: found.signal_time,
        entry: Number(found.entry),
        stop: Number(found.stop_loss),
        t1: Number(found.target_1),
        t2: found.target_2 == null ? null : Number(found.target_2),
        details: found.details || {}
      } : { symbol, status: "WAIT" };
    });
    return send(res, 200, {
      ok: true,
      strategy: "Alpha Current Strategy",
      websiteOnly: true,
      telegram: "DISABLED",
      durationMs: result.durationMs,
      scanned: Number(market.scanned || 0),
      setups: Number(market.setups || 0),
      errors: Number(market.errors || 0),
      skipped: Number(market.skipped || 0),
      results
    });
  } catch (error) {
    console.error("Alpha website scan failed:", error.message);
    return send(res, 502, { ok: false, error: error.message || "Alpha analysis is temporarily unavailable." });
  }
};

module.exports.config = { maxDuration: 60 };
