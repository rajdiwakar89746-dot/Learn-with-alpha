export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  res.setHeader('Cache-Control', 's-maxage=180, stale-while-revalidate=300');
  const upstream = 'https://showmytrades.com/api/public/calendar/v1?impact=all&days=7&format=json';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);

  try {
    const response = await fetch(upstream, {
      headers: { Accept: 'application/json', 'User-Agent': 'LearnWithAlpha/1.0' },
      signal: controller.signal
    });
    if (!response.ok) throw new Error('Calendar provider HTTP ' + response.status);
    const data = await response.json();
    if (!Array.isArray(data.events)) throw new Error('Calendar response format was unexpected');

    const now = Math.floor(Date.now() / 1000);
    const events = data.events
      .filter((event) => event && Number.isFinite(Number(event.ts)) && Number(event.ts) >= now - 3600)
      .sort((a, b) => Number(a.ts) - Number(b.ts));

    return res.status(200).json({
      source: 'Economic calendar',
      serverTime: data.server_time || now,
      events,
      count: events.length,
      updatedAt: new Date().toISOString()
    });
  } catch (error) {
    return res.status(502).json({ error: 'Economic calendar is temporarily unavailable.' });
  } finally {
    clearTimeout(timer);
  }
}