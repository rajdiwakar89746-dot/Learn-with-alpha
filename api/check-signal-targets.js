module.exports = async function legacyTargetMonitorDisabled(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "POST required" });
  }
  return res.status(410).json({
    ok: false,
    error: "This legacy target monitor is disabled. Alpha Strategy TP/SL updates are handled by the Supabase Alpha target monitor."
  });
};
