export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
  const queries = ['stock market', 'bitcoin', 'economy', 'NIFTY 50'];
  const blocked = /prediction market|sportsbook|sports betting|betting odds|casino/i;
  const collected = new Map();

  try {
    await Promise.all(queries.map(async (query) => {
      const params = new URLSearchParams({
        q: query,
        quotesCount: '0',
        newsCount: '20',
        listsCount: '0'
      });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const response = await fetch('https://query1.finance.yahoo.com/v1/finance/search?' + params.toString(), {
          headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 LearnWithAlpha/1.0' },
          signal: controller.signal
        });
        if (!response.ok) throw new Error('News provider HTTP ' + response.status);
        const data = await response.json();
        for (const item of (Array.isArray(data.news) ? data.news : [])) {
          const title = String(item.title || '').trim();
          const url = String(item.link || '').trim();
          const publisher = String(item.publisher || 'Yahoo Finance');
          if (!title || !/^https:\/\//i.test(url) || blocked.test(title + ' ' + publisher)) continue;
          const key = url.split('?')[0];
          if (!collected.has(key)) collected.set(key, {
            title,
            url,
            publisher,
            publishedAt: Number(item.providerPublishTime) || null
          });
        }
      } finally {
        clearTimeout(timer);
      }
    }));

    const articles = [...collected.values()]
      .sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0))
      .slice(0, 60);
    if (!articles.length) return res.status(502).json({ error: 'No market headlines are available right now.' });
    return res.status(200).json({ source: 'Yahoo Finance', articles, count: articles.length, updatedAt: new Date().toISOString() });
  } catch (error) {
    return res.status(502).json({ error: 'Market news is temporarily unavailable.' });
  }
}