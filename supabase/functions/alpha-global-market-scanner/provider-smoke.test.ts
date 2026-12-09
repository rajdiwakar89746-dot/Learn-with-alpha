import { assert, assertExists } from "jsr:@std/assert@1";

Deno.test("Binance public Spot API exposes a tradable USDT universe", async () => {
  const response = await fetch("https://data-api.binance.vision/api/v3/exchangeInfo");
  assert(response.ok, `Binance exchangeInfo HTTP ${response.status}`);
  const data = await response.json();
  assert(Array.isArray(data.symbols), "Binance response must include symbols[]");
  assert(data.symbols.some((item: any) => item.status === "TRADING" && item.quoteAsset === "USDT"));
});

Deno.test("BiQuote active catalogue matches the Forex scanner assumptions", async () => {
  const response = await fetch("https://biquote.io/api/active");
  assert(response.ok, `BiQuote active HTTP ${response.status}`);
  const data = await response.json();
  const list = Array.isArray(data) ? data : data?.data ?? data?.symbols ?? [];
  assert(Array.isArray(list), `Unexpected BiQuote active shape: ${JSON.stringify(data).slice(0, 600)}`);
  const pairs = list.filter((item: any) =>
    String(item.type ?? "").toLowerCase() === "forex" &&
    /^[A-Z]{6}$/.test(String(item.name ?? "").toUpperCase())
  );
  assert(pairs.length > 0, `No Forex pairs matched expected type/name fields. Sample: ${JSON.stringify(list.slice(0, 3))}`);
  const pair = String(pairs[0].name).toUpperCase();
  const barsResponse = await fetch(`https://biquote.io/api/${pair}/ohlc?interval=15m&limit=5`);
  assert(barsResponse.ok, `BiQuote OHLC HTTP ${barsResponse.status} for ${pair}`);
  const barsData = await barsResponse.json();
  assert(Array.isArray(barsData?.bars), `Expected bars[] for ${pair}; got keys ${Object.keys(barsData ?? {}).join(",")}`);
  assert(barsData.bars.length > 0, `No OHLC bars returned for ${pair}`);
  assertExists(barsData.bars[0].tickVolume, "OHLC bar missing tickVolume");
});

Deno.test("Yahoo Finance exposes the expected EURUSD intraday candle shape", async () => {
  const response = await fetch("https://query1.finance.yahoo.com/v8/finance/chart/EURUSD%3DX?range=5d&interval=15m", {
    headers: { "User-Agent": "Mozilla/5.0 AlphaScanner", Accept: "application/json" },
  });
  assert(response.ok, `Yahoo chart HTTP ${response.status}`);
  const data = await response.json();
  const result = data?.chart?.result?.[0];
  assertExists(result, `Yahoo chart missing result: ${JSON.stringify(data?.chart?.error ?? {}).slice(0, 500)}`);
  assert(Array.isArray(result.timestamp) && result.timestamp.length > 0, "Yahoo chart missing timestamps");
  for (const key of ["open", "high", "low", "close"]) {
    assert(Array.isArray(result.indicators?.quote?.[0]?.[key]), `Yahoo chart missing ${key}[]`);
  }
});
