// Alpha AI voice endpoint — ElevenLabs Adam multilingual TTS.
// The ElevenLabs API key is read only on the server and is never sent to the browser.
const {safeFetch,requireSameOrigin,enforceRateLimit,getSupabaseUser}=require('../lib/security');
module.exports = async function alphaVoice(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if(!requireSameOrigin(req,res))return;
  let rate;
  try { rate = await enforceRateLimit(req, 'alpha-voice', 20, 60); }
  catch (_) { return res.status(503).json({ error: 'Security rate-limit service is temporarily unavailable.' }); }
  if (!rate.allowed) { res.setHeader('Retry-After', String(rate.retryAfterSeconds)); return res.status(429).json({ error: 'Request limit reached. Please wait and try again.' }); }
  const bearer=String(req.headers.authorization||'').replace(/^Bearer\\s+/i,'');
  if(!bearer)return res.status(401).json({error:'Sign in required.'});
  let user;
  try{user=await getSupabaseUser(bearer)}catch(_){return res.status(503).json({error:'Authentication service unavailable.'})}
  if(!user)return res.status(401).json({error:'Sign in required.'});
  const apiKey = process.env.Alpha_voice_api || process.env.ELEVENLABS_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'ElevenLabs is not configured. Add Alpha_voice_api in Vercel.' });

  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text) return res.status(400).json({ error: 'Text is required.' });
  if (text.length > 2500) return res.status(413).json({ error: 'Text is too long. Keep voice responses under 2500 characters.' });

  try {
    const upstream = await safeFetch('https://api.elevenlabs.io/v1/text-to-speech/pNInz6obpgDQGcFmaJgB?output_format=mp3_22050_32', {
      method: 'POST',
      headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({
        text,
        model_id: 'eleven_multilingual_v2',
        voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.15, use_speaker_boost: true, speed: 1.0 }
      }),
      signal: AbortSignal.timeout(30_000)
    });

    if (!upstream.ok) {
      const detail = await upstream.text().catch(() => '');
      const status = upstream.status === 401 || upstream.status === 403 ? 502 : upstream.status === 429 ? 429 : 502;
      return res.status(status).json({
        error: upstream.status === 401 || upstream.status === 403
          ? 'ElevenLabs rejected the configured API key or its permissions.'
          : upstream.status === 429
            ? 'ElevenLabs voice quota or rate limit reached.'
            : 'ElevenLabs could not generate speech.',
        providerStatus: upstream.status,
        detail: detail.slice(0, 300)
      });
    }

    const audio = Buffer.from(await upstream.arrayBuffer());
    if (!audio.length) return res.status(502).json({ error: 'ElevenLabs returned empty audio.' });
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Content-Length', String(audio.length));
    res.setHeader('Content-Disposition', 'inline; filename="alpha-voice.mp3"');
    return res.status(200).send(audio);
  } catch (error) {
    return res.status(502).json({ error: error?.name === 'TimeoutError' ? 'ElevenLabs voice request timed out.' : 'Alpha voice service could not complete the request.' });
  }
};
