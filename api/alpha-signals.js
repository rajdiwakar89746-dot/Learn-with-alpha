module.exports = async function alphaSignals(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "GET required" });
  }
  const base = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const secret = process.env.SUPABASE_SECRET_KEY || "";
  const anon = process.env.SUPABASE_ANON_KEY || "";
  const auth = String(req.headers.authorization || "");
  if (!base || !secret || !anon) return res.status(503).json({ ok: false, error: "Service configuration missing" });
  if (!auth.startsWith("Bearer ")) return res.status(401).json({ ok: false, error: "Login required" });
  try {
    const verify = await fetch(base + "/auth/v1/user", { headers: { apikey: anon, Authorization: auth } });
    if (!verify.ok) return res.status(401).json({ ok: false, error: "Session expired" });
    const serviceHeaders = {
      apikey: secret,
      ...(secret.startsWith("sb_secret_") ? {} : { Authorization: "Bearer " + secret })
    };
    const fields = "id,market,symbol,direction,entry_timeframe,signal_time,entry,stop_loss,target_1,target_2,status,strategy_version,telegram_sent_at,target_1_hit_at,target_2_hit_at,stop_loss_hit_at,created_at";
    const response = await fetch(base + "/rest/v1/alpha_market_scan_candidates?select=" + fields + "&order=signal_time.desc&limit=100", { headers: serviceHeaders });
    if (!response.ok) throw new Error("Signal store query failed");
    const rows = await response.json();
    return res.status(200).json({ ok: true, signals: rows });
  } catch (error) {
    console.error("Alpha signals read failed:", error.message);
    return res.status(502).json({ ok: false, error: "Signals are temporarily unavailable" });
  }
};
