const json = (res, status, body) => res.status(status).json(body);

async function getUser(token, url, anonKey) {
  const r = await fetch(url + '/auth/v1/user', {
    headers: { apikey: anonKey, Authorization: 'Bearer ' + token }
  });
  if (!r.ok) return null;
  return r.json();
}

async function dbRequest(url, secret, path, options = {}) {
  return fetch(url + '/rest/v1/' + path, {
    ...options,
    headers: {
      apikey: secret,
      ...(secret.startsWith('sb_secret_') ? {} : { Authorization: 'Bearer ' + secret }),
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
}

module.exports = async function consumeAlphaAnalysis(req, res) {
  if (!['GET', 'POST'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST');
    return json(res, 405, { error: 'Method not allowed' });
  }
  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const anonKey = process.env.SUPABASE_ANON_KEY;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!url || !anonKey || !secretKey) {
    return json(res, 503, { error: 'Secure Alpha Strategy access is not configured.' });
  }
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) return json(res, 401, { error: 'Please log in to use Alpha Strategy.' });
    const user = await getUser(token, url, anonKey);
    if (!user?.id) return json(res, 401, { error: 'Your session expired. Please log in again.' });

    const courseResponse = await dbRequest(url, secretKey,
      'courses?select=id&slug=eq.alpha-strategy-full-analysis&is_published=eq.true');
    if (!courseResponse.ok) throw new Error('Could not check full-analysis membership.');
    const courses = await courseResponse.json();
    const fullCourse = courses[0];
    if (!fullCourse) throw new Error('Full-analysis membership is not published.');

    const entitlementResponse = await dbRequest(url, secretKey,
      'course_entitlements?select=id,expires_at&user_id=eq.' + encodeURIComponent(user.id) +
      '&course_id=eq.' + encodeURIComponent(fullCourse.id) + '&status=eq.active&or=' +
      encodeURIComponent('(expires_at.is.null,expires_at.gt.' + new Date().toISOString() + ')'));
    if (!entitlementResponse.ok) throw new Error('Could not verify your full-analysis access.');
    const unlimited = (await entitlementResponse.json()).length > 0;

    if (unlimited) return json(res, 200, { allowed: true, unlimited: true, balance: null, cost: 0 });

    if (req.method === 'GET') {
      const creditResponse = await dbRequest(url, secretKey,
        'alpha_scan_credits?select=tokens_balance&user_id=eq.' + encodeURIComponent(user.id));
      if (!creditResponse.ok) throw new Error('Could not load your free analysis balance.');
      const rows = await creditResponse.json();
      const balance = Number(rows[0]?.tokens_balance || 0);
      return json(res, 200, { allowed: balance >= 10, unlimited: false, balance, cost: 10 });
    }

    const consumeResponse = await dbRequest(url, secretKey, 'rpc/alpha_consume_scan_tokens', {
      method: 'POST',
      body: JSON.stringify({ p_user_id: user.id, p_cost: 10 })
    });
    if (!consumeResponse.ok) {
      console.error('Alpha scan credit consume failed:', await consumeResponse.text());
      throw new Error('Could not securely use your free analysis credit.');
    }
    const result = await consumeResponse.json();
    const row = Array.isArray(result) ? result[0] : result;
    const balance = Number(row?.tokens_balance || 0);
    const consumed = row?.consumed === true;
    return json(res, 200, { allowed: consumed, consumed, unlimited: false, balance, cost: consumed ? 10 : 0 });
  } catch (error) {
    console.error('Alpha analysis access error:', error.message);
    return json(res, 502, { error: error.message || 'Could not verify Alpha Strategy access.' });
  }
};
