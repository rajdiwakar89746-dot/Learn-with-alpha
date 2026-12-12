const json = (res, status, body) => res.status(status).json(body);

module.exports = async function publishAlphaSignals(req, res) {
  if (req.method === "GET") {
    const base = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
    const serviceKey = process.env.SUPABASE_SECRET_KEY || "";
    const anonKey = process.env.SUPABASE_ANON_KEY || "";
    const auth = String(req.headers.authorization || "");
    if (!base || !serviceKey || !anonKey) return json(res, 503, { ok: false, error: "Service configuration missing" });
    if (!auth.startsWith("Bearer ")) return json(res, 401, { ok: false, error: "Login required" });
    try {
      const verified = await fetch(base + "/auth/v1/user", { headers: { apikey: anonKey, Authorization: auth } });
      if (!verified.ok) return json(res, 401, { ok: false, error: "Session expired" });
      const headers = {
        apikey: serviceKey,
        ...(serviceKey.startsWith("sb_secret_") ? {} : { Authorization: "Bearer " + serviceKey })
      };
      const fields = "id,market,symbol,direction,entry_timeframe,signal_time,entry,stop_loss,target_1,target_2,status,strategy_version,telegram_sent_at,target_1_hit_at,target_2_hit_at,stop_loss_hit_at,created_at";
      const response = await fetch(base + "/rest/v1/alpha_market_scan_candidates?select=" + fields + "&strategy_version=eq.alpha_current&order=signal_time.desc&limit=100", { headers });
      if (!response.ok) throw new Error("Signal store query failed");
      return json(res, 200, { ok: true, signals: await response.json() });
    } catch (error) {
      console.error("Alpha signals read failed:", error.message);
      return json(res, 502, { ok: false, error: "Signals are temporarily unavailable" });
    }
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return json(res, 405, { ok: false, error: "POST required" });
  }

  const base = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const serviceKey = process.env.SUPABASE_SECRET_KEY || "";
  const anonKey = process.env.SUPABASE_ANON_KEY || "";
  if (!base || !serviceKey || !anonKey) {
    return json(res, 503, { ok: false, error: "Supabase configuration missing" });
  }

  const auth = String(req.headers.authorization || "");
  if (!auth.startsWith("Bearer ")) {
    return json(res, 401, { ok: false, error: "Login required" });
  }
  try {
    const verified = await fetch(base + "/auth/v1/user", {
      headers: { apikey: anonKey, Authorization: auth },
      signal: AbortSignal.timeout(10000)
    });
    if (!verified.ok) {
      return json(res, 401, { ok: false, error: "Session expired" });
    }
  } catch (error) {
    console.error("Alpha publisher authentication failed:", error.message);
    return json(res, 502, { ok: false, error: "Authentication service unavailable" });
  }

  const replayPersonal = req.body?.replay_personal === true;
  const candidates = Array.isArray(req.body?.signals) ? req.body.signals : [];
  if (!replayPersonal && !candidates.length) return json(res, 200, { ok: true, posted: 0, duplicates: 0, invalid: 0 });
  if (!replayPersonal && candidates.length > 30) return json(res, 400, { ok: false, error: "Too many candidate signals" });

  const verifiedCandidates = replayPersonal ? [] : candidates.map(item => ({
    symbol: String(item?.symbol || "").toUpperCase(),
    status: String(item?.status || "").toUpperCase(),
    entryTF: String(item?.entryTF || "").toUpperCase(),
    signalTime: Number(item?.signalTime)
  })).filter(item =>
    /^[A-Z0-9]{2,20}USDT$/.test(item.symbol) &&
    ["LONG", "SHORT"].includes(item.status) &&
    ["5M", "15M"].includes(item.entryTF) &&
    Number.isFinite(item.signalTime)
  );
  if (!replayPersonal && !verifiedCandidates.length) {
    return json(res, 200, { ok: true, posted: 0, duplicates: 0, invalid: candidates.length });
  }

  const serviceHeaders = {
    apikey: serviceKey,
    ...(serviceKey.startsWith("sb_secret_") ? {} : { Authorization: "Bearer " + serviceKey }),
    "Content-Type": "application/json"
  };

  try {
    const keyResponse = await fetch(base + "/rest/v1/rpc/alpha_get_scan_key", {
      method: "POST",
      headers: serviceHeaders,
      body: "{}"
    });
    if (!keyResponse.ok) throw new Error("Could not authorize the Alpha scanner");
    const scanKey = String(await keyResponse.json() || "");
    if (!scanKey) throw new Error("Alpha scanner key is not configured");

    const scanResponse = await fetch(base + "/functions/v1/alpha-auto-scanner", {
      method: "POST",
      headers: {
        apikey: anonKey,
        Authorization: "Bearer " + anonKey,
        "Content-Type": "application/json",
        "x-scan-key": scanKey
      },
      body: JSON.stringify(replayPersonal ? { trigger: "website", replay_personal: true } : { trigger: "website", candidates: verifiedCandidates })
    });
    const result = await scanResponse.json().catch(() => ({}));
    if (!scanResponse.ok || !result.ok) {
      return json(res, 502, {
        ok: false,
        error: result.error || "Alpha Strategy verification or Telegram publishing failed",
        posted: Number(result.posted || 0),
        failed: Number(result.failed || 0),
        errors: Number(result.errors || 0)
      });
    }

    return json(res, 200, {
      ok: true,
      strategy: "alpha_current",
      scanned: Number(result.scanned || 0),
      setups: Number(result.setups || 0),
      posted: Number(result.posted || 0),
      duplicates: Number(result.duplicates || 0),
      skipped: Number(result.skipped || 0),
      replayed: Number(result.replayed || 0),
      invalid: Number(result.failed || 0) + Number(result.errors || 0)
    });
  } catch (error) {
    console.error("Alpha Strategy publisher bridge failed:", error.message);
    return json(res, 502, { ok: false, error: "Alpha Strategy publisher unavailable" });
  }
};
