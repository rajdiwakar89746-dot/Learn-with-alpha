const SUPABASE_URL = (process.env.SUPABASE_URL || "https://ipfovjhslrquheuyabsg.supabase.co").replace(/\/$/, "");
const SERVICE_KEY = process.env.SUPABASE_SECRET_KEY || "";

module.exports = async function trackRecord(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "GET required" });
  }
  if (!SERVICE_KEY) {
    return res.status(503).json({ ok: false, error: "Track record service configuration missing" });
  }
  const headers = {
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
      headers,
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error("Track record query failed HTTP " + response.status);
    const rows = await response.json();
    const trades = rows
      .filter(row => row.target_1_hit_at || row.target_2_hit_at)
      .map(row => {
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
    return res.status(200).json({ ok: true, count: trades.length, trades });
  } catch (error) {
    console.error("Track record load failed:", error.message);
    return res.status(502).json({ ok: false, error: "Track record is temporarily unavailable." });
  }
};

module.exports.config = { maxDuration: 15 };
