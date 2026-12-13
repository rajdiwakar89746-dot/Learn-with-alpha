const json = (res, status, body) => res.status(status).json(body);
module.exports = async function expireTelegramMembers(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return json(res, 405, { ok: false }); }
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  return json(res, 410, { ok: false, disabled: true, message: 'Telegram membership expiry integration is disabled.' });
};
