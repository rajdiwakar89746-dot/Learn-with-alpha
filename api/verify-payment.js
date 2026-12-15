const {safeFetch,requireSameOrigin,enforceRateLimit}=require('../lib/security');
const crypto = require('crypto');

const json = (res, status, body) => res.status(status).json(body);
async function dbRequest(url, secret, path, options = {}) {
  return safeFetch(url + '/rest/v1/' + path, {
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
  const r = await safeFetch('https://api.razorpay.com/v1/' + path, {
    method,
    headers: { Authorization: 'Basic ' + auth, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data?.error?.description || 'Razorpay could not confirm the payment.');
  return data;
}
async function getUser(token, url, anonKey) {
  const r = await safeFetch(url + '/auth/v1/user', { headers: { apikey: anonKey, Authorization: 'Bearer ' + token } });
  if (!r.ok) return null;
  return r.json();
}
module.exports = async function verifyPayment(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return json(res, 405, { verified: false, error: 'Method not allowed' }); }
  if (!requireSameOrigin(req,res)) return;
  let rate;
  try { rate = await enforceRateLimit(req, 'verify-payment', 12, 60); }
  catch (_) { return json(res, 503, { error: 'Security rate-limit service is temporarily unavailable.' }); }
  if (!rate.allowed) { res.setHeader('Retry-After', String(rate.retryAfterSeconds)); return json(res, 429, { error: 'Request limit reached. Please wait and try again.' }); }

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
      console.error('Entitlement grant failed; upstream status:', grant.status);
      return json(res, 503, { verified: false, error: 'Payment was captured, but course activation is delayed. Contact support with your order ID.' });
    }

    if (pending.referral_code) {
      const partnerResponse = await dbRequest(url, secretKey,
        'referral_partners?select=id,code,commission_rate&code=eq.' + encodeURIComponent(pending.referral_code) + '&is_active=eq.true');
      if (!partnerResponse.ok) throw new Error('Could not validate referral attribution.');
      const partners = await partnerResponse.json();
      const partner = partners[0];
      if (partner) {
        const rate = Number(partner.commission_rate);
        const commissionPaise = Math.round(Number(confirmedPayment.amount) * rate / 100);
        const conversion = await dbRequest(url, secretKey, 'referral_conversions?on_conflict=provider_payment_id', {
          method: 'POST',
          headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
          body: JSON.stringify({
            partner_id: partner.id,
            course_payment_id: pending.id,
            provider_payment_id: paymentId,
            user_id: user.id,
            course_id: pending.course_id,
            amount_paise: Number(confirmedPayment.amount),
            commission_rate: rate,
            commission_paise: commissionPaise,
            status: 'pending'
          })
        });
        if (!conversion.ok) {
          console.error('Referral conversion could not be recorded; upstream status:', conversion.status);
          return json(res, 503, { verified: false, error: 'Payment is captured and course access is active, but referral attribution is pending. Retry verification or contact support with your order ID.' });
        }
      }
    }

    const telegramInviteUrl = null;
    const telegramMessage = isAlphaStrategy ? 'Telegram access is disabled.' : null;
    return json(res, 200, {
      verified: true, courseId: pending.course_id,
      ...(isAlphaStrategy ? { expiresAt, telegramInviteUrl, telegramMessage } : {}),
      message: isAlphaStrategy ? 'Payment captured. Alpha Strategy access is active for 30 days.' : 'Payment captured and course access activated.'
    });
  } catch (error) {
    console.error('Payment verification failed.');
    return json(res, 502, { verified: false, error: 'Could not finish secure payment verification. Please do not pay again; contact support if money was deducted.' });
  }
};