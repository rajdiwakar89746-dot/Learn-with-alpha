'use strict';

const crypto = require('crypto');
const json = (res, status, body) => res.status(status).json(body);

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

async function telegram(token, method, payload) {
  const response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) {
    const error = new Error(data.description || ('Telegram ' + method + ' failed'));
    error.httpStatus = response.status;
    throw error;
  }
  return data.result;
}

module.exports = async function telegramHealth(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return json(res, 405, { ok: false, error: 'GET required' });
  }

  const expected = process.env.CRON_SECRET || '';
  const supplied = String(req.headers['x-cron-secret'] || req.headers.authorization || '')
    .replace(/^Bearer\\s+/i, '');
  if (!expected || !safeEqual(supplied, expected)) {
    return json(res, 401, { ok: false, error: 'Unauthorized' });
  }

  const token = process.env.BOT_TOKEN || '';
  const chatId = process.env.PRIVATE_CHANNEL_ID || '';
  const checks = {
    botTokenConfigured: Boolean(token),
    channelIdConfigured: Boolean(chatId),
    botIdentity: { ok: false },
    channel: { ok: false },
    botAdmin: { ok: false }
  };

  if (!token || !chatId) {
    return json(res, 503, { ok: false, checks, error: 'BOT_TOKEN or PRIVATE_CHANNEL_ID is missing in this deployment environment.' });
  }

  try {
    const bot = await telegram(token, 'getMe', {});
    checks.botIdentity = {
      ok: true,
      username: bot.username || null,
      expectedUsername: 'LearnWithAlphaStrategyBot',
      matchesExpected: String(bot.username || '').toLowerCase() === 'learnwithalphastrategybot'
    };

    if (!checks.botIdentity.matchesExpected) {
      return json(res, 409, { ok: false, checks, error: 'BOT_TOKEN belongs to a different Telegram bot. Set the token from @LearnWithAlphaStrategyBot in Vercel.' });
    }

    let chat;
    try {
      chat = await telegram(token, 'getChat', { chat_id: chatId });
      checks.channel = { ok: true, title: chat.title || null, type: chat.type || null };
    } catch (error) {
      checks.channel = { ok: false, httpStatus: error.httpStatus || null, error: error.message };
      return json(res, 502, { ok: false, checks, error: 'Telegram could not find or access the configured signal channel. Check PRIVATE_CHANNEL_ID and add the bot to the channel.' });
    }

    try {
      const member = await telegram(token, 'getChatMember', { chat_id: chatId, user_id: bot.id });
      checks.botAdmin = { ok: ['creator', 'administrator'].includes(member.status), status: member.status };
    } catch (error) {
      checks.botAdmin = { ok: false, httpStatus: error.httpStatus || null, error: error.message };
    }

    const ok = checks.botIdentity.ok && checks.botIdentity.matchesExpected &&
      checks.channel.ok && checks.botAdmin.ok;
    return json(res, ok ? 200 : 409, {
      ok,
      checks,
      error: ok ? null : 'The bot must be an administrator in the configured Telegram channel before signals can be published.'
    });
  } catch (error) {
    checks.botIdentity = {
      ok: false,
      httpStatus: error.httpStatus || null,
      error: error.message
    };
    const tokenFailure = error.httpStatus === 404;
    return json(res, 502, {
      ok: false,
      checks,
      error: tokenFailure
        ? 'Telegram returned HTTP 404 for getMe. BOT_TOKEN is invalid, revoked, or copied incorrectly. Generate a fresh token in @BotFather and update Vercel.'
        : 'Telegram bot identity check failed. Verify BOT_TOKEN in Vercel and try again.'
    });
  }
};
