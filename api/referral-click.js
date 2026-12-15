const {safeFetch,enforceRateLimit}=require('../lib/security');

async function dbRequest(url, secret, path, options = {}) {
  return safeFetch(url + '/rest/v1/' + path, {
    ...options,
    headers: {
      apikey: secret,
      ...(secret.startsWith('sb_secret_') ? {} : { Authorization: 'Bearer ' + secret }),
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
}

module.exports = async function referralClick(req, res) {
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return res.status(405).end('Method not allowed'); }
  const code = String(req.query?.code || '').trim().toUpperCase();
  const home = '/';
  if (!/^[A-Z0-9_-]{4,32}$/.test(code)) return res.redirect(302, home);

  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) return res.redirect(302, home);

  try {
    const rate = await enforceRateLimit(req, 'referral-click', 120, 60);
    if (!rate.allowed) return res.redirect(302, home);
    const found = await dbRequest(url, secret,
      'referral_partners?select=id,code&code=eq.' + encodeURIComponent(code) + '&is_active=eq.true');
    if (!found.ok) return res.redirect(302, home);
    const rows = await found.json();
    const partner = rows[0];
    if (!partner) return res.redirect(302, home);

    const referrer = String(req.headers.referer || '').slice(0, 500) || null;
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 300) || null;
    await dbRequest(url, secret, 'referral_clicks', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ partner_id: partner.id, code: partner.code, referrer, user_agent: userAgent })
    });
    res.setHeader('Set-Cookie', 'lwa_ref=' + encodeURIComponent(partner.code) + '; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax');
    return res.redirect(302, home);
  } catch (_) {
    return res.redirect(302, home);
  }
};
