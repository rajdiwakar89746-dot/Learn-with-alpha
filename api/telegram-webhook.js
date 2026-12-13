const crypto = require('crypto');
const json = (res, status, body) => res.status(status).json(body);
module.exports = async function telegramWebhook(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return json(res, 405, { ok: false }); }
  const botToken = process.env.BOT_TOKEN || '';
  const channelId = process.env.PRIVATE_CHANNEL_ID || '';
  const secretToken = process.env.TELEGRAM_WEBHOOK_SECRET || '';
  const suppliedToken = Buffer.from(String(req.headers['x-telegram-bot-api-secret-token'] || ''));
  const expectedToken = Buffer.from(secretToken);
  const secretMatches = suppliedToken.length === expectedToken.length &&
    expectedToken.length > 0 && crypto.timingSafeEqual(suppliedToken, expectedToken);
  if (!botToken || !channelId || !secretMatches) {
    return json(res, 401, { ok: false });
  }
  const update = req.body || {};
  const memberUpdate = update.chat_member;
  if (!memberUpdate || String(memberUpdate.chat?.id) !== String(channelId)) return json(res, 200, { ok: true, ignored: true });
  const inviteLink = memberUpdate.invite_link?.invite_link;
  const telegramUser = memberUpdate.new_chat_member?.user;
  const status = memberUpdate.new_chat_member?.status;
  if (!inviteLink || !telegramUser?.id) return json(res, 200, { ok: true, ignored: true });
  const base = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const secret = process.env.SUPABASE_SECRET_KEY || '';
  if (!base || !secret) return json(res, 503, { ok: false });
  const headers = {
    apikey: secret,
    ...(secret.startsWith('sb_secret_') ? {} : { Authorization: 'Bearer ' + secret }),
    'Content-Type': 'application/json'
  };
  const query = 'alpha_telegram_memberships?invite_link=eq.' + encodeURIComponent(inviteLink);
  const lookup = await fetch(base + '/rest/v1/' + query, { headers });
  if (!lookup.ok) return json(res, 500, { ok: false });
  const rows = await lookup.json();
  if (!rows.length) return json(res, 200, { ok: true, unmatched: true });
  const joined = ['member','administrator','creator'].includes(status);
  const patch = await fetch(base + '/rest/v1/' + query, {
    method: 'PATCH',
    headers: { ...headers, Prefer: 'return=minimal' },
    body: JSON.stringify({
      telegram_user_id: String(telegramUser.id),
      telegram_username: telegramUser.username || null,
      status: joined ? 'joined' : 'invited',
      joined_at: joined ? new Date().toISOString() : null,
      updated_at: new Date().toISOString()
    })
  });
  if (!patch.ok) return json(res, 500, { ok: false });
  return json(res, 200, { ok: true, linked: true });
};