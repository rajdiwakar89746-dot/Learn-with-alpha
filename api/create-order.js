const {safeFetch,requireSameOrigin,enforceRateLimit}=require('../lib/security');
const Razorpay = require('razorpay');
const crypto = require('crypto');

const json = (res, status, body) => res.status(status).json(body);
async function getUser(token, url, anonKey) {
  const r = await safeFetch(url + '/auth/v1/user', { headers: { apikey: anonKey, Authorization: 'Bearer ' + token } });
  if (!r.ok) return null;
  return r.json();
}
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
function getReferralCookie(req) {
  const raw = String(req.headers.cookie || '');
  const match = raw.match(/(?:^|;\s*)lwa_ref=([A-Z0-9_-]{4,32})(?:;|$)/);
  return match ? match[1] : null;
}
async function handleReferralClick(req, res) {
  const code = String(req.query?.ref || '').trim().toUpperCase();
  const redirectHome = () => { res.statusCode = 302; res.setHeader('Location', '/'); return res.end(); };
  if (!/^[A-Z0-9_-]{4,32}$/.test(code)) return redirectHome();
  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) return redirectHome();
  try {
    const rate = await enforceRateLimit(req, 'referral-click', 120, 60);
    if (!rate.allowed) return redirectHome();
    const found = await dbRequest(url, secret,
      'referral_partners?select=id,code&code=eq.' + encodeURIComponent(code) + '&is_active=eq.true');
    if (!found.ok) return redirectHome();
    const partner = (await found.json())[0];
    if (!partner) return redirectHome();
    const click = await dbRequest(url, secret, 'referral_clicks', {
      method: 'POST', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        partner_id: partner.id, code: partner.code,
        referrer: String(req.headers.referer || '').slice(0, 500) || null,
        user_agent: String(req.headers['user-agent'] || '').slice(0, 300) || null
      })
    });
    if (!click.ok) return redirectHome();
    res.setHeader('Set-Cookie', 'lwa_ref=' + encodeURIComponent(partner.code) + '; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax');
    return redirectHome();
  } catch (_) { return redirectHome(); }
}
async function handleReferralReport(req, res) {
  const token = String(req.query?.report || '');
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) return json(res, 404, { error: 'Report link is invalid or expired.' });
  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) return json(res, 503, { error: 'Report service is unavailable.' });
  try {
    const rate = await enforceRateLimit(req, 'referral-report', 30, 60);
    if (!rate.allowed) return json(res, 429, { error: 'Too many requests. Try again shortly.' });
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const found = await dbRequest(url, secret,
      'referral_partners?select=id,name,code,commission_rate&report_token_hash=eq.' + tokenHash);
    if (!found.ok) return json(res, 503, { error: 'Could not load report.' });
    const partner = (await found.json())[0];
    if (!partner) return json(res, 404, { error: 'Report link is invalid or has been replaced.' });
    const rowsResponse = await dbRequest(url, secret,
      'referral_conversions?select=course_id,amount_paise,commission_rate,commission_paise,status,created_at&partner_id=eq.' + partner.id + '&order=created_at.desc&limit=500');
    if (!rowsResponse.ok) return json(res, 503, { error: 'Could not load sales report.' });
    const rows = await rowsResponse.json();
    const courseIds = [...new Set(rows.map(x => x.course_id))];
    let courseMap = {};
    if (courseIds.length) {
      const coursesResponse = await dbRequest(url, secret,
        'courses?select=id,title&id=in.(' + courseIds.map(encodeURIComponent).join(',') + ')');
      if (coursesResponse.ok) courseMap = Object.fromEntries((await coursesResponse.json()).map(x => [x.id, x.title]));
    }
    const sales = rows.map(x => ({
      course: courseMap[x.course_id] || 'Course',
      amount_paise: x.amount_paise,
      commission_paise: x.commission_paise,
      commission_rate: x.commission_rate,
      status: x.status,
      created_at: x.created_at
    }));
    const totalCommission = sales.reduce((n,x) => n + Number(x.commission_paise || 0), 0);
    const paidCommission = sales.filter(x => x.status === 'paid').reduce((n,x) => n + Number(x.commission_paise || 0), 0);
    res.setHeader('Cache-Control', 'no-store');
    return json(res, 200, {
      partner: { name: partner.name, code: partner.code, commission_rate: partner.commission_rate },
      total_sales: sales.length,
      total_revenue_paise: sales.reduce((n,x) => n + Number(x.amount_paise || 0), 0),
      total_commission_paise: totalCommission,
      paid_commission_paise: paidCommission,
      pending_commission_paise: totalCommission - paidCommission,
      sales
    });
  } catch (_) {
    return json(res, 503, { error: 'Could not load report right now.' });
  }
}
module.exports = async (req, res) => {
  if (req.method === 'GET' && req.query?.ref) return handleReferralClick(req, res);
  if (req.method === 'GET' && req.query?.report) return handleReferralReport(req, res);
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST, GET'); return json(res, 405, { error: 'Method not allowed' }); }
  if (!requireSameOrigin(req,res)) return;
  let rate;
  try { rate = await enforceRateLimit(req, 'create-order', 6, 60); }
  catch (_) { return json(res, 503, { error: 'Security rate-limit service is temporarily unavailable.' }); }
  if (!rate.allowed) { res.setHeader('Retry-After', String(rate.retryAfterSeconds)); return json(res, 429, { error: 'Request limit reached. Please wait and try again.' }); }

  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const anonKey = process.env.SUPABASE_ANON_KEY;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!url || !anonKey || !secretKey || !keyId || !keySecret) {
    return json(res, 503, { error: 'Secure payment setup is incomplete. Ask the site administrator to finish server configuration.' });
  }
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) return json(res, 401, { error: 'Please sign in before purchasing a course.' });
    const user = await getUser(token, url, anonKey);
    if (!user?.id) return json(res, 401, { error: 'Your session expired. Please sign in again.' });
    const courseTitle = String((req.body || {}).course || '');
    const courseResponse = await dbRequest(url, secretKey,
      'courses?select=id,title,slug,fee_inr,is_published&title=eq.' + encodeURIComponent(courseTitle) + (courseTitle === 'Alpha Strategy' ? '' : '&is_published=eq.true'));
    if (!courseResponse.ok) throw new Error('Could not load the published course price.');
    const matches = await courseResponse.json();
    const course = matches[0];
    if (!course || !Number.isInteger(course.fee_inr) || course.fee_inr <= 0) return json(res, 400, { error: 'This course is not available for purchase.' });

    let referralCode = getReferralCookie(req);
    if (referralCode) {
      const referralCheck = await dbRequest(url, secretKey,
        'referral_partners?select=code&code=eq.' + encodeURIComponent(referralCode) + '&is_active=eq.true');
      if (!referralCheck.ok || !(await referralCheck.json()).length) referralCode = null;
    }

    const existing = await dbRequest(url, secretKey,
      'course_entitlements?select=id&user_id=eq.' + encodeURIComponent(user.id) + '&course_id=eq.' + encodeURIComponent(course.id) + '&status=eq.active&or=' + encodeURIComponent('(expires_at.is.null,expires_at.gt.' + new Date().toISOString() + ')'));
    if (!existing.ok) throw new Error('Could not check your course access.');
    if ((await existing.json()).length) return json(res, 409, { error: 'You already have access to this course. Open My Courses.' });

    const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
    const order = await razorpay.orders.create({
      amount: course.fee_inr * 100, currency: 'INR',
      receipt: 'lwa_' + Date.now() + '_' + user.id.slice(0, 8),
      notes: { course_id: course.id, course_slug: course.slug, user_id: user.id }
    });
    const save = await dbRequest(url, secretKey, 'course_payments', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        user_id: user.id, course_id: course.id, amount_paise: order.amount,
        currency: order.currency, status: 'pending', provider: 'razorpay',
        provider_order_id: order.id,
        ...(referralCode ? { referral_code: referralCode } : {})
      })
    });
    if (!save.ok) {
      console.error('Pending payment record could not be persisted; upstream status:', save.status);
      return json(res, 503, { error: 'Payment order was created but could not be safely recorded. Do not pay; contact support.' });
    }
    return json(res, 200, { keyId, orderId: order.id, amount: order.amount, currency: order.currency, course: course.title });
  } catch (error) {
    console.error('Create order failed.');
    return json(res, 502, { error: 'Could not create a secure payment order. Please try again later.' });
  }
};