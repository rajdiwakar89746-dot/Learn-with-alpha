const json = (res, status, body) => res.status(status).json(body);
module.exports = async function telegramWebhook(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return json(res, 405, { ok: false }); }
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  return json(res, 410, { ok: false, disabled: true, message: 'Telegram integration has been permanently disabled for this deployment.' });
}
