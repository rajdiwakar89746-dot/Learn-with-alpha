export type AlphaSignalFormatInput = {
  market: "CRYPTO" | "FOREX" | "GOLD";
  symbol: string;
  direction: "LONG" | "SHORT";
  entry: number;
  stop: number;
  target1: number;
  target2: number | null;
  entryTf: "5M" | "15M";
  setupTf: "15M";
  structure: string;
  pattern: string;
  rayCount: number;
  ema5: string;
  ema15: string;
  ema1h: string;
  ema4h: string;
  signalTime: number;
  rank: number;
};

function price(value: number, pointSize: number, market: "CRYPTO" | "FOREX"): string {
  const decimals = market === "FOREX"
    ? (pointSize === 0.001 ? 3 : 5)
    : Math.min(8, Math.max(2, (String(pointSize).split(".")[1] || "").length));
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

export function formatAlphaTelegramSignal(input: AlphaSignalFormatInput, pointSize: number): string {
  const crypto = input.market === "CRYPTO";
  const title = crypto ? "🟢 <b>LEARN WITH ALPHA</b>\\n<b>CRYPTO SIGNAL</b>" : input.market === "GOLD" ? "🟡 <b>LEARN WITH ALPHA</b>\\n<b>GOLD SIGNAL</b>" : "🟢 <b>ALPHA STRATEGY</b>\\n<b>FOREX SIGNAL</b>";
  const side = input.direction === "LONG" ? "🟢 BUY / LONG" : "🔴 SELL / SHORT";
  const pair = input.market === "GOLD" ? input.symbol.replace(/^XAU/, "XAU/") : crypto && input.symbol.endsWith("USDT")
    ? input.symbol.slice(0, -4) + "/USDT"
    : input.market === "FOREX" && input.symbol.length === 6
    ? input.symbol.slice(0, 3) + "/" + input.symbol.slice(3)
    : input.symbol;
  const rr1 = Math.abs(input.target1 - input.entry) / Math.abs(input.entry - input.stop);
  const rr2 = input.target2 === null ? null : Math.abs(input.target2 - input.entry) / Math.abs(input.entry - input.stop);
  const date = new Date(input.signalTime).toISOString().replace("T", " ").slice(0, 16) + " UTC";
  const marketLabel = crypto ? "Crypto • Top 50 non-stablecoin pairs by 24h quote volume" : input.market === "GOLD" ? "Gold • XAU/USD" : "Forex • 10 major currency pairs";
  const target2 = input.target2 === null
    ? "⏳ <b>TP2:</b> Not confirmed — structure resistance/support"
    : `🎯 <b>TP2 (1:${rr2?.toFixed(0)}):</b> ${price(input.target2, pointSize, input.market)}`;
  return [
    title,
    "",
    `<b>${pair}</b>  |  ${side}`,
    `📊 <b>Market:</b> ${marketLabel}`,
    "",
    `📍 <b>Entry:</b> ${price(input.entry, pointSize, input.market)}`,
    `🛑 <b>Stop Loss:</b> ${price(input.stop, pointSize, input.market)}`,
    `🎯 <b>TP1 (1:${rr1.toFixed(0)}):</b> ${price(input.target1, pointSize, input.market)}`,
    target2,
    "",
    `⏱️ <b>Entry TF:</b> ${input.entryTf}  |  <b>Setup:</b> ${input.setupTf}`,
    `🧭 <b>Structure:</b> ${input.structure}`,
    `📈 <b>Pattern:</b> ${input.pattern}`,
    `📐 <b>EMA 200:</b> 5M ${input.ema5} • 15M ${input.ema15} • 1H ${input.ema1h} • 4H ${input.ema4h}`,
    `🪜 <b>Ray confirmations:</b> ${input.rayCount}/3 (Monthly–Weekly–Daily)`,
    `🏅 <b>Universe rank:</b> #${input.rank}`,
    `🕒 <b>Signal time:</b> ${date}`,
    "",
    "<b>ALPHA STRATEGY</b> • Discipline • Risk Management",
    "<i>Educational signal format. Confirm price and risk before any trade.</i>",
  ].join("\n");
}
