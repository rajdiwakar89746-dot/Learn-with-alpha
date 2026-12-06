'use strict';
const crypto = require('crypto');

const json = (res, status, body) => res.status(status).json(body);
const timingSafeEqualHex = (a, b) => {
  if (!/^[a-f0-9]{64}$/i.test(a || '') || !/^[a-f0-9]{64}$/i.test(b || '')) return false;
  const aa = Buffer.from(a, 'hex'), bb = Buffer.from(b, 'hex');
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
};
function dbHeaders(secret) {
  return {
    apikey: secret,
    ...(secret.startsWith('sb_secret_') ? {} : { Authorization: 'Bearer ' + secret }),
    'Content-Type': 'application/json'
  };
}
async function db(url, secret, path, options = {}) {
  return fetch(url + '/rest/v1/' + path, {
    ...options,
    headers: { ...dbHeaders(secret), ...(options.headers || {}) }
  });
}
async function telegram(token, method, payload) {
  const response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12000)
  });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.description || 'Telegram verification failed.');
  return data.result;
}
async function authenticate(req, url, anonKey) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const response = await fetch(url + '/auth/v1/user', {
    headers: { apikey: anonKey, Authorization: 'Bearer ' + token }
  });
  if (!response.ok) return null;
  const user = await response.json();
  return user && user.id ? user : null;
}
function validateTelegramLogin(payload, botToken) {
  if (!payload || typeof payload !== 'object' || !payload.id || !payload.auth_date || !payload.hash) return false;
  const authDate = Number(payload.auth_date);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || authDate > now + 30 || now - authDate > 86400) return false;
  const check = Object.keys(payload).filter(k => k !== 'hash' && payload[k] !== undefined && payload[k] !== null)
    .sort().map(k => k + '=' + String(payload[k])).join('\n');
  const secret = crypto.createHash('sha256').update(botToken).digest();
  const expected = crypto.createHmac('sha256', secret).update(check).digest('hex');
  return timingSafeEqualHex(expected, String(payload.hash));
}
async function getMembership(token, chatId, telegramUserId) {
  const member = await telegram(token, 'getChatMember', { chat_id: chatId, user_id: telegramUserId });
  const active = ['creator', 'administrator', 'member'].includes(member.status) ||
    (member.status === 'restricted' && member.is_member === true);
  return { active, status: member.status };
}
async function ensureCredits(url, secret, userId) {
  const inserted = await db(url, secret, 'alpha_scan_credits?on_conflict=user_id', {
    method: 'POST',
    headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
    body: JSON.stringify({ user_id: userId })
  });
  if (!inserted.ok) throw new Error('Could not initialize scan credits.');
  const response = await db(url, secret, 'alpha_scan_credits?select=tokens_balance&user_id=eq.' + encodeURIComponent(userId));
  if (!response.ok) throw new Error('Could not read scan credits.');
  const rows = await response.json();
  if (!rows[0]) throw new Error('Scan credit account was not created.');
  return Number(rows[0].tokens_balance);
}
async function findTelegramLink(url, secret, userId) {
  const response = await db(url, secret, 'alpha_telegram_user_links?select=telegram_user_id,telegram_username&user_id=eq.' + encodeURIComponent(userId));
  if (!response.ok) throw new Error('Could not read Telegram link.');
  const rows = await response.json();
  return rows[0] || null;
}
async function verifyBotAdmin(botToken, chatId) {
  const bot = await telegram(botToken, 'getMe', {});
  if (String(bot.username || '').toLowerCase() !== 'learnwithalphastrategybot') {
    const error = new Error('The server BOT_TOKEN must belong to @LearnWithAlphaStrategyBot.');
    error.statusCode = 409;
    throw error;
  }
  const member = await telegram(botToken, 'getChatMember', { chat_id: chatId, user_id: bot.id });
  if (!['creator', 'administrator'].includes(member.status)) {
    const error = new Error('The Learn With Alpha bot must be an administrator in Alpha Premium Signals.');
    error.statusCode = 409;
    throw error;
  }
}
module.exports = async function alphaScanAccess(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return json(res, 405, { ok: false, error: 'POST required' }); }
  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const anonKey = process.env.SUPABASE_ANON_KEY || '';
  const secret = process.env.SUPABASE_SECRET_KEY || '';
  const botToken = process.env.BOT_TOKEN || '';
  const chatId = process.env.PRIVATE_CHANNEL_ID || '';
  if (!url || !anonKey || !secret || !botToken || !chatId) {
    return json(res, 503, { ok: false, error: 'Scan access is not fully configured on the server.' });
  }
  try {
    const user = await authenticate(req, url, anonKey);
    if (!user) return json(res, 401, { ok: false, error: 'Please log in to Learn With Alpha first.' });
    const body = req.body || {};
    const action = String(body.action || 'status');
    let balance = await ensureCredits(url, secret, user.id);

    if (action === 'link_telegram') {
      const tgUser = body.telegram;
      if (!validateTelegramLogin(tgUser, botToken)) return json(res, 400, { ok: false, error: 'Telegram login could not be verified. Try linking again.' });
      await verifyBotAdmin(botToken, chatId);
      const membership = await getMembership(botToken, chatId, Number(tgUser.id));
      if (!membership.active) return json(res, 403, { ok: false, error: 'Join Alpha Premium Signals first, then link your Telegram account.', membership: membership.status });
      const response = await db(url, secret, 'alpha_telegram_user_links?on_conflict=user_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify({
          user_id: user.id, telegram_user_id: Number(tgUser.id),
          telegram_username: tgUser.username ? String(tgUser.username).slice(0, 64) : null,
          updated_at: new Date().toISOString()
        })
      });
      if (response.status === 409) return json(res, 409, { ok: false, error: 'This Telegram account is already linked to another Learn With Alpha account.' });
      if (!response.ok) {
        const detail = await response.text();
        if (detail.includes('duplicate key') || detail.includes('unique constraint')) return json(res, 409, { ok: false, error: 'This Telegram account is already linked to another Learn With Alpha account.' });
        throw new Error('Could not save Telegram link.');
      }
      return json(res, 200, { ok: true, linked: true, unlimited: true, balance, telegramUsername: tgUser.username || null });
    }

    if (action === 'status' || action === 'authorize_scan') {
      const link = await findTelegramLink(url, secret, user.id);
      let unlimited = false, membership = 'not_linked';
      if (link) {
        try {
          await verifyBotAdmin(botToken, chatId);
          const result = await getMembership(botToken, chatId, Number(link.telegram_user_id));
          membership = result.status;
          unlimited = result.active;
        } catch (membershipError) {
          // Fail closed for unlimited access, but do not block a token-paid scan
          // when Telegram is temporarily unavailable or the bot admin role is missing.
          membership = 'verification_unavailable';
          console.warn('Telegram membership could not be verified; using token access:', membershipError.message);
        }
      }
      if (action === 'authorize_scan' && !unlimited) {
        const consumed = await db(url, secret, 'rpc/alpha_consume_scan_tokens', {
          method: 'POST',
          body: JSON.stringify({ p_user_id: user.id, p_cost: 10 })
        });
        if (!consumed.ok) throw new Error('Could not deduct scan tokens securely.');
        const rows = await consumed.json();
        const result = rows[0];
        if (!result || result.consumed !== true) {
          return json(res, 402, { ok: false, error: 'You do not have enough tokens. Join Alpha Premium Signals for unlimited scans.', balance: Number(result?.tokens_balance ?? balance), membership });
        }
        balance = Number(result.tokens_balance);
        return json(res, 200, { ok: true, unlimited: false, balance, charged: 10, membership });
      }
      return json(res, 200, { ok: true, unlimited, balance, charged: 0, membership });
    }
    return json(res, 400, { ok: false, error: 'Unknown scan access action.' });
  } catch (error) {
    console.error('Alpha scan access error:', error.message);
    return json(res, error.statusCode || 502, { ok: false, error: error.statusCode ? error.message : 'Could not verify scan access. Please try again.' });
  }
};
