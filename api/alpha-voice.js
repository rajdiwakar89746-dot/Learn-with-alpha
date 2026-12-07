// Alpha AI voice endpoint — ElevenLabs Adam multilingual TTS.
// The ElevenLabs API key is read only on the server and is never sent to the browser.
const recentRequests = new Map();
module.exports = async function alphaVoice(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Best-effort same-origin guard for browser requests.
  const origin = req.headers.origin;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (origin && host) {
    try {
      if (new URL(origin).host !== host) return res.status(403).json({ error: 'Cross-origin request blocked.' });
    } catch (_) {
      return res.status(403).json({ error: 'Invalid request origin.' });
    }
  }

  // Lightweight per-instance abuse guard; do not rely on it as a distributed rate limiter.
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  const now = Date.now();
  const bucket = recentRequests.get(ip) || { start: now, count: 0 };
  if (now - bucket.start > 60_000) { bucket.start = now; bucket.count = 0; }
  bucket.count += 1;
  recentRequests.set(ip, bucket);
  if (bucket.count > 20) return res.status(429).json({ error: 'Voice request limit reached. Please wait a minute.' });
  if (recentRequests.size > 500) {
    for (const [key, value] of recentRequests) if (now - value.start > 120_000) recentRequests.delete(key);
  }

  const apiKey = process.env.Alpha_voice_api || process.env.ELEVENLABS_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'ElevenLabs is not configured. Add Alpha_voice_api in Vercel.' });

  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text) return res.status(400).json({ error: 'Text is required.' });
  if (text.length > 2500) return res.status(413).json({ error: 'Text is too long. Keep voice responses under 2500 characters.' });

  try {
    const upstream = await fetch('https://api.elevenlabs.io/v1/text-to-speech/pNInz6obpgDQGcFmaJgB?output_format=mp3_22050_32', {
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
