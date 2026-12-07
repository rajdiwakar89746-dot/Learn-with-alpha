// Alpha AI chart explanation powered by OpenAI Responses API.
// The API key remains server-side in Vercel Environment Variables.
const recentRequests = new Map();
module.exports = async function alphaChat(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const origin = req.headers.origin;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (origin && host) {
    try {
      if (new URL(origin).host !== host) return res.status(403).json({ error: 'Cross-origin request blocked.' });
    } catch (_) {
      return res.status(403).json({ error: 'Invalid request origin.' });
    }
  }

  // Lightweight per-instance abuse guard; use a distributed limiter for strict global enforcement.
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  const now = Date.now();
  const bucket = recentRequests.get(ip) || { start: now, count: 0 };
  if (now - bucket.start > 60_000) { bucket.start = now; bucket.count = 0; }
  bucket.count += 1;
  recentRequests.set(ip, bucket);
  if (bucket.count > 12) return res.status(429).json({ error: 'Alpha AI request limit reached. Please wait a minute.' });
  if (recentRequests.size > 500) {
    for (const [key, value] of recentRequests) if (now - value.start > 120_000) recentRequests.delete(key);
  }

  const apiKey = process.env.ALPHA_AI_API_KEY || process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: 'OpenAI is not configured. Add ALPHA_AI_API_KEY in Vercel.' });
  }

  try {
    const body = req.body || {};
    const context = body.context;
    if (!context || typeof context !== 'object' || Array.isArray(context)) {
      return res.status(400).json({ error: 'Chart context is required.' });
    }

    const serialized = JSON.stringify(context);
    if (serialized.length > 12000) return res.status(413).json({ error: 'Chart context is too large.' });
    const safeContext = serialized;
    const upstream = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: 'gpt-6.2-astra',
        instructions: [
          'You are Alpha AI, a careful crypto chart-analysis assistant.',
          'Explain only the supplied chart facts. Do not invent live prices, indicators, levels, or events.',
          'Do not create a buy/sell signal or claim certainty. Clearly distinguish observation from interpretation.',
          'Mention that this is educational chart analysis, not financial advice.',
          'Reply in concise, simple Hindi/Hinglish. Use short paragraphs.'
        ].join(' '),
        input: 'Explain this chart context for the trader:\n' + safeContext,
        max_output_tokens: 350
      })
    });

    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      const message = data?.error?.message || 'OpenAI request failed.';
      return res.status(upstream.status === 429 ? 429 : 502).json({ error: message });
    }

    const answer = (data.output || [])
      .filter(item => item.type === 'message')
      .flatMap(item => item.content || [])
      .filter(item => item.type === 'output_text')
      .map(item => item.text || '')
      .join('\n')
      .trim();

    if (!answer) return res.status(502).json({ error: 'OpenAI returned an empty answer.' });
    return res.status(200).json({ answer, model: data.model || 'gpt-6.2-astra' });
  } catch (error) {
    return res.status(500).json({ error: 'Alpha AI could not complete the analysis.' });
  }
};
