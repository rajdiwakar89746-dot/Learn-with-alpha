const crypto = require('crypto');

const json = (res, status, body) => res.status(status).json(body);
async function dbRequest(url, secret, path, options = {}) {
  return fetch(url + '/rest/v1/' + path, {
    ...options,
    headers: {
      // Legacy service_role JWTs need Authorization as well as apikey.
      // New sb_secret_ keys are not JWTs and must only be sent as apikey.
      apikey: secret,
      ...(secret.startsWith('sb_secret_') ? {} : { Authorization: 'Bearer ' + secret }),
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
}
async function razorpayRequest(path, keyId, keySecret, method = 'GET', body) {
  const auth = Buffer.from(keyId + ':' + keySecret).toString('base64');
  const r = await fetch('https://api.razorpay.com/v1/' + path, {
    method,
    headers: { Authorization: 'Basic ' + auth, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data?.error?.description || 'Razorpay could not confirm the payment.');
  return data;
}
async function getUser(token, url, anonKey) {
  const r = await fetch(url + '/auth/v1/user', { headers: { apikey: anonKey, Authorization: 'Bearer ' + token } });
  if (!r.ok) return null;
  return r.json();
}
module.exports = async function verifyPayment(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return json(res, 405, { verified: false, error: 'Method not allowed' }); }
  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const anonKey = process.env.SUPABASE_ANON_KEY;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!url || !anonKey || !secretKey || !keyId || !keySecret) {
    return json(res, 503, { verified: false, error: 'Secure payment verification is not fully configured.' });
  }
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) return json(res, 401, { verified: false, error: 'Please sign in again.' });
    const user = await getUser(token, url, anonKey);
    if (!user?.id) return json(res, 401, { verified: false, error: 'Your session expired. Please sign in again.' });

    const body = req.body || {};
    const orderId = body.razorpay_order_id;
    const paymentId = body.razorpay_payment_id;
    const signature = body.razorpay_signature;
    if (![orderId, paymentId, signature].every(x => typeof x === 'string' && x.length) ||
        !/^[a-f0-9]{64}$/i.test(signature)) {
      return json(res, 400, { verified: false, error: 'Payment details are incomplete.' });
    }
    const expected = crypto.createHmac('sha256', keySecret).update(orderId + '|' + paymentId).digest();
    const received = Buffer.from(signature, 'hex');
    if (received.length !== expected.length || !crypto.timingSafeEqual(expected, received)) {
      return json(res, 400, { verified: false, error: 'Payment signature could not be verified.' });
    }

    const pendingResponse = await dbRequest(url, secretKey,
      'course_payments?select=*&provider_order_id=eq.' + encodeURIComponent(orderId) +
      '&user_id=eq.' + encodeURIComponent(user.id));
    if (!pendingResponse.ok) throw new Error('Could not find your pending order.');
    const rows = await pendingResponse.json();
    const pending = rows[0];
    if (!pending) return json(res, 404, { verified: false, error: 'This payment order does not belong to your account.' });

    const [order, payment] = await Promise.all([
      razorpayRequest('orders/' + encodeURIComponent(orderId), keyId, keySecret),
      razorpayRequest('payments/' + encodeURIComponent(paymentId), keyId, keySecret)
    ]);
    if (order.id !== orderId || order.amount !== pending.amount_paise || order.currency !== 'INR' ||
        order.notes?.user_id !== user.id || order.notes?.course_id !== pending.course_id) {
      return json(res, 400, { verified: false, error: 'Payment order details do not match this account or course.' });
    }
    if (payment.order_id !== orderId || payment.amount !== pending.amount_paise ||
        payment.currency !== 'INR' || payment.status === 'failed') {
      return json(res, 400, { verified: false, error: 'Razorpay payment amount or status does not match the course order.' });
    }

    let confirmedPayment = payment;
    if (payment.status === 'authorized') {
      confirmedPayment = await razorpayRequest('payments/' + encodeURIComponent(paymentId) + '/capture',
        keyId, keySecret, 'POST', { amount: pending.amount_paise, currency: 'INR' });
    }
    if (confirmedPayment.status !== 'captured' || confirmedPayment.amount !== pending.amount_paise ||
        confirmedPayment.order_id !== orderId) {
      return json(res, 409, { verified: false, error: 'Payment is not captured yet. Course access has not been granted.' });
    }

    const updatePayment = await dbRequest(url, secretKey,
      'course_payments?provider_order_id=eq.' + encodeURIComponent(orderId) + '&user_id=eq.' + encodeURIComponent(user.id), {
        method: 'PATCH', headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ status: 'captured', provider_payment_id: paymentId, updated_at: new Date().toISOString() })
      });
    if (!updatePayment.ok) throw new Error('Payment confirmed, but payment history could not be updated. Retry verification.');

    const courseResponse = await dbRequest(url, secretKey,
      'courses?select=slug&id=eq.' + encodeURIComponent(pending.course_id));
    if (!courseResponse.ok) throw new Error('Could not identify the purchased course.');
    const courseRows = await courseResponse.json();
    const isAlphaStrategy = courseRows[0]?.slug === 'alpha-strategy';
    const paymentCreatedAt = Number(confirmedPayment.created_at);
    const expiresAt = isAlphaStrategy && Number.isFinite(paymentCreatedAt) && paymentCreatedAt > 0
      ? new Date(paymentCreatedAt * 1000 + 30 * 24 * 60 * 60 * 1000).toISOString()
      : null;
    const entitlementPayload = {
      user_id: user.id, course_id: pending.course_id, status: 'active',
      payment_provider: 'razorpay', provider_order_id: orderId,
      provider_payment_id: paymentId, granted_at: new Date().toISOString()
    };
    if (isAlphaStrategy) entitlementPayload.expires_at = expiresAt;
    const grant = await dbRequest(url, secretKey, 'course_entitlements?on_conflict=provider_payment_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(entitlementPayload)
    });
    if (!grant.ok) {
      console.error('Entitlement grant failed:', await grant.text());
      return json(res, 503, { verified: false, error: 'Payment was captured, but course activation is delayed. Contact support with your order ID.' });
    }

    let telegramInviteUrl = null;
    let telegramMessage = null;
    if (isAlphaStrategy) {
      const botToken = process.env.BOT_TOKEN || '';
      const channelId = process.env.PRIVATE_CHANNEL_ID || '';
      const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET || '';
      if (botToken && channelId && webhookSecret) {
        try {
          if (!/^[A-Za-z0-9_-]{1,256}$/.test(webhookSecret)) {
            throw new Error('Telegram webhook secret must use only letters, numbers, underscores, or hyphens.');
          }
          const webhook = await fetch('https://api.telegram.org/bot' + botToken + '/setWebhook', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              url: 'https://learn-with-alpha.vercel.app/api/telegram-webhook',
              secret_token: webhookSecret,
              allowed_updates: ['chat_member']
            })
          });
          const webhookResult = await webhook.json();
          if (!webhook.ok || !webhookResult.ok) throw new Error('Telegram webhook setup failed');

          const existingMembership = await dbRequest(url, secretKey,
            'alpha_telegram_memberships?select=invite_link,status&provider_payment_id=eq.' + encodeURIComponent(paymentId));
          const existingRows = existingMembership.ok ? await existingMembership.json() : [];
          if (existingRows[0]?.invite_link && ['invited','joined'].includes(existingRows[0].status)) {
            telegramInviteUrl = existingRows[0].invite_link;
          } else {
            const inviteResponse = await fetch('https://api.telegram.org/bot' + botToken + '/createChatInviteLink', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: channelId,
                name: 'Alpha Strategy ' + paymentId.slice(-8),
                expire_date: Math.floor(new Date(expiresAt).getTime() / 1000),
                member_limit: 1
              })
            });
            const inviteResult = await inviteResponse.json();
            if (!inviteResponse.ok || !inviteResult.ok || !inviteResult.result?.invite_link) {
              throw new Error(inviteResult.description || 'Telegram invite creation failed');
            }
            telegramInviteUrl = inviteResult.result.invite_link;
            const saveMembership = await dbRequest(url, secretKey, 'alpha_telegram_memberships?on_conflict=provider_payment_id', {
              method: 'POST',
              headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
              body: JSON.stringify({
                user_id: user.id, course_id: pending.course_id,
                provider_payment_id: paymentId, chat_id: channelId,
                invite_link: telegramInviteUrl, invite_expires_at: expiresAt,
                access_expires_at: expiresAt, status: 'invited',
                updated_at: new Date().toISOString()
              })
            });
            if (!saveMembership.ok) throw new Error('Could not save Telegram membership record');
          }
        } catch (telegramError) {
          console.error('Telegram access setup failed:', telegramError.message);
          telegramInviteUrl = null;
          telegramMessage = 'Payment is verified, but Telegram access could not be created automatically. Please contact support with your payment ID.';
        }
      } else {
        telegramMessage = 'Payment is verified. Telegram bot, channel, or independent webhook secret is missing on the server.';
      }
    }
    return json(res, 200, {
      verified: true, courseId: pending.course_id,
      ...(isAlphaStrategy ? { expiresAt, telegramInviteUrl, telegramMessage } : {}),
      message: isAlphaStrategy ? 'Payment captured. Alpha Strategy access is active for 30 days.' : 'Payment captured and course access activated.'
    });
  } catch (error) {
    console.error('Payment verification failed:', error.message);
    return json(res, 502, { verified: false, error: 'Could not finish secure payment verification. Please do not pay again; contact support if money was deducted.' });
  }
};