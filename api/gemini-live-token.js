// Gemini Live API ephemeral-token endpoint.
// Keep GEMINI_API_KEY server-side; never return it to the browser.
const json = (res, status, body) => res.status(status).json(body);

async function getUser(token, url, anonKey) {
  const r = await fetch(url + '/auth/v1/user', {
    headers: { apikey: anonKey, Authorization: 'Bearer ' + token }
  });
  if (!r.ok) return null;
  return r.json();
}

module.exports = async function geminiLiveToken(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return json(res, 405, { error: 'Method not allowed' });
  }

  const supabaseUrl = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
  const geminiApiKey = process.env.GEMINI_API_KEY;

  if (!supabaseUrl || !supabaseAnonKey || !geminiApiKey) {
    return json(res, 503, {
      error: 'Voice service is not configured yet. The administrator must add the required server environment variables.'
    });
  }

  try {
    const auth = req.headers.authorization || '';
    const userToken = auth.replace(/^Bearer\s+/i, '');
    if (!userToken) return json(res, 401, { error: 'Please sign in to use Alpha AI Voice.' });

    const user = await getUser(userToken, supabaseUrl, supabaseAnonKey);
    if (!user || !user.id) return json(res, 401, { error: 'Your session expired. Please sign in again.' });

    const now = Date.now();
    const expires = new Date(now + 30 * 60 * 1000).toISOString();
    const startsBy = new Date(now + 60 * 1000).toISOString();

    const tokenResponse = await fetch('https://generativelanguage.googleapis.com/v1beta/auth_tokens', {
      method: 'POST',
      headers: {
        'x-goog-api-key': geminiApiKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        uses: 1,
        expireTime: expires,
        newSessionExpireTime: startsBy,
        bidiGenerateContentSetup: {
          model: 'models/gemini-4-live',
          generationConfig: {
            responseModalities: ['AUDIO']
          },
          systemInstruction: {
            parts: [{
              text: 'You are Sheru Bhai, the friendly Hindi-speaking voice assistant for Learn With Alpha. Speak naturally and clearly in Hindi or the language the student uses. Explain chart concepts, market structure, candles, indicators and visible chart data in an educational way. Never give buy/sell recommendations, trade entries, targets or personalized financial advice. If asked, explain that you can describe the chart but do not tell the student what trade to take. Keep answers concise and conversational.'
            }]
          }
        }
      })
    });

    const data = await tokenResponse.json().catch(() => ({}));
    if (!tokenResponse.ok || !data.name) {
      console.error('Gemini token provisioning failed:', tokenResponse.status, data);
      return json(res, 502, { error: 'Google voice service could not issue a session token. Please try again later.' });
    }

    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return json(res, 200, {
      token: data.name,
      expiresAt: data.expireTime || expires,
      model: 'gemini-4-live'
    });
  } catch (err) {
    console.error('Gemini Live token endpoint error:', err);
    return json(res, 500, { error: 'Could not start Alpha AI Voice. Please try again.' });
  }
};
