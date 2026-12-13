// Alpha AI chart explanation powered by OpenAI Responses API.
// The API key remains server-side in Vercel Environment Variables.
const {safeFetch,requireSameOrigin,enforceRateLimit,getSupabaseUser}=require('../lib/security');
module.exports = async function alphaChat(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if(!requireSameOrigin(req,res))return;

  let rate;
  try { rate = await enforceRateLimit(req, 'alpha-chat', 12, 60); }
  catch (_) { return res.status(503).json({ error: 'Security rate-limit service is temporarily unavailable.' }); }
  if (!rate.allowed) { res.setHeader('Retry-After', String(rate.retryAfterSeconds)); return res.status(429).json({ error: 'Request limit reached. Please wait and try again.' }); }
  const bearer=String(req.headers.authorization||'').replace(/^Bearer\\s+/i,'');
  if(!bearer)return res.status(401).json({error:'Sign in required.'});
  let user;
  try{user=await getSupabaseUser(bearer)}catch(_){return res.status(503).json({error:'Authentication service unavailable.'})}
  if(!user)return res.status(401).json({error:'Sign in required.'});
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
    const upstream = await safeFetch('https://api.openai.com/v1/responses', {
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
