const json = (res, status, body) => res.status(status).json(body);
async function telegram(botToken, method, payload) {
  const response = await fetch('https://api.telegram.org/bot' + botToken + '/' + method, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.description || method + ' failed');
  return data.result;
}
module.exports = async function expireTelegramMembers(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return json(res, 405, { ok: false }); }
  const botToken = process.env.BOT_TOKEN || '';
  const cronSecret = process.env.CRON_SECRET || botToken;
  const auth = (req.headers.authorization || '').replace(/^Bearer\\s+/i, '');
  if (!botToken || !cronSecret || auth !== cronSecret) return json(res, 401, { ok: false });
  const base = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const secret = process.env.SUPABASE_SECRET_KEY || '';
  if (!base || !secret) return json(res, 503, { ok: false, error: 'Database configuration missing' });
  const headers = {
    apikey: secret,
    ...(secret.startsWith('sb_secret_') ? {} : { Authorization: 'Bearer ' + secret }),
    'Content-Type': 'application/json'
  };
  const now = new Date().toISOString();
  const query = 'alpha_telegram_memberships?select=id,chat_id,telegram_user_id,status&status=in.(invited,joined)&access_expires_at=lte.' + encodeURIComponent(now);
  const lookup = await fetch(base + '/rest/v1/' + query, { headers });
  if (!lookup.ok) return json(res, 502, { ok: false, error: 'Could not load expired subscriptions' });
  const rows = await lookup.json();
  let removed = 0, failed = 0, expiredInvites = 0;
  for (const member of rows) {
    try {
      if (member.status === 'joined' && member.telegram_user_id) {
        await telegram(botToken, 'banChatMember', { chat_id: member.chat_id, user_id: Number(member.telegram_user_id), revoke_messages: false });
        await telegram(botToken, 'unbanChatMember', { chat_id: member.chat_id, user_id: Number(member.telegram_user_id), only_if_banned: true });
        removed++;
      } else {
        expiredInvites++;
      }
      await fetch(base + '/rest/v1/alpha_telegram_memberships?id=eq.' + encodeURIComponent(member.id), {
        method: 'PATCH', headers: { ...headers, Prefer: 'return=minimal' },
        body: JSON.stringify({ status: member.status === 'joined' ? 'removed' : 'expired', removed_at: now, updated_at: now })
      });
    } catch (error) {
      failed++;
      console.error('Telegram expiry failed for membership', member.id, error.message);
    }
  }
  return json(res, 200, { ok: failed === 0, checked: rows.length, removed, expiredInvites, failed });
};