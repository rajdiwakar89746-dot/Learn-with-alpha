const {safeFetch,requireSameOrigin,enforceRateLimit}=require('../lib/security');
// Gemini Live API ephemeral-token endpoint.
// The long-lived Gemini key stays on the server; only a short-lived token reaches the browser.
const json = (res, status, body) => res.status(status).json(body);

async function getUser(token, url, anonKey) {
  const r = await safeFetch(url + '/auth/v1/user', {
    headers: { apikey: anonKey, Authorization: 'Bearer ' + token }
  });
  if (!r.ok) return null;
  return r.json();
}

module.exports = async function geminiLiveToken(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return json(res, 405, { error: 'Method not allowed' }); }
  if (!requireSameOrigin(req,res)) return;
  let rate;
  try { rate = await enforceRateLimit(req, 'gemini-live-token', 6, 60); }
  catch (_) { return json(res, 503, { error: 'Security rate-limit service is temporarily unavailable.' }); }
  if (!rate.allowed) { res.setHeader('Retry-After', String(rate.retryAfterSeconds)); return json(res, 429, { error: 'Request limit reached. Please wait and try again.' }); }


  const supabaseUrl = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
  const geminiApiKey = process.env.GEMINI_API_KEY;
  if (!supabaseUrl || !supabaseAnonKey || !geminiApiKey) {
    return json(res, 503, { error: 'Voice service is not configured. Check server environment variables.' });
  }

  try {
    const userToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!userToken) return json(res, 401, { error: 'Please sign in to use Alpha AI Voice.' });
    const user = await getUser(userToken, supabaseUrl, supabaseAnonKey);
    if (!user?.id) return json(res, 401, { error: 'Your session expired. Please sign in again.' });

    const now = Date.now();
    const expires = new Date(now + 30 * 60 * 1000).toISOString();
    const startsBy = new Date(now + 60 * 1000).toISOString();
    const systemText = 'You are Sheru Bhai, the friendly Hindi-speaking voice assistant for Learn With Alpha. Speak naturally and clearly in Hindi or the language the student uses. Explain chart concepts, market structure, candles, indicators and visible chart data in an educational way. Never give buy/sell recommendations, trade entries, targets or personalized financial advice. You may explain what is visible in the chart, but never tell the student what trade to take. Keep answers concise and conversational.';

    const tokenResponse = await safeFetch('https://generativelanguage.googleapis.com/v1alpha/auth_tokens', {
      method: 'POST',
      headers: { 'x-goog-api-key': geminiApiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uses: 1,
        expireTime: expires,
        newSessionExpireTime: startsBy,
        httpOptions: { apiVersion: 'v1alpha' },
        liveConnectConstraints: {
          model: 'models/gemini-3.8-live',
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } }
            },
            systemInstruction: { parts: [{ text: systemText }] },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            sessionResumption: {}
          }
        }
      })
    });

    const data = await tokenResponse.json().catch(() => ({}));
    if (!tokenResponse.ok || !data.name) {
      console.error('Gemini token provisioning failed; upstream status:', tokenResponse.status);
      return json(res, 502, { error: data?.error?.message || 'Google voice service could not issue a session token.' });
    }
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return json(res, 200, { token: data.name, expiresAt: data.expireTime || expires, model: 'gemini-3.8-live' });
  } catch (err) {
    console.error('Gemini Live token endpoint failed.');
    return json(res, 500, { error: 'Could not start Alpha AI Voice. Please try again.' });
  }
};
