import { assert, assertStringIncludes } from "jsr:@std/assert@1";
import { formatAlphaTelegramSignal } from "./telegram-format.ts";

Deno.test("Crypto message uses approved Learn With Alpha branding and targets", () => {
  const message = formatAlphaTelegramSignal({
    market: "CRYPTO", symbol: "BTCUSDT", direction: "LONG",
    entry: 100, stop: 99, target1: 102, target2: 105,
    entryTf: "5M", setupTf: "15M", structure: "Bullish BOS",
    pattern: "Hammer", rayCount: 3, ema15: "BULLISH",
    ema1h: "BULLISH", ema4h: "BULLISH", signalTime: 1760000000000, rank: 1,
  }, 0.01);
  assertStringIncludes(message, "LEARN WITH ALPHA");
  assertStringIncludes(message, "CRYPTO SIGNAL");
  assertStringIncludes(message, "BTC/USDT");
  assertStringIncludes(message, "BUY / LONG");
  assertStringIncludes(message, "Stop Loss");
  assertStringIncludes(message, "TP1");
  assertStringIncludes(message, "TP2");
  assertStringIncludes(message, "5M");
});

Deno.test("Forex message uses approved Alpha Strategy branding and formats JPY precision", () => {
  const message = formatAlphaTelegramSignal({
    market: "FOREX", symbol: "USDJPY", direction: "SHORT",
    entry: 150.125, stop: 150.225, target1: 149.925, target2: 149.625,
    entryTf: "15M", setupTf: "15M", structure: "Bearish CHoCH",
    pattern: "Doji", rayCount: 2, ema15: "BEARISH",
    ema1h: "BEARISH", ema4h: "BEARISH", signalTime: 1760000000000, rank: 2,
  }, 0.001);
  assertStringIncludes(message, "ALPHA STRATEGY");
  assertStringIncludes(message, "FOREX SIGNAL");
  assertStringIncludes(message, "USD/JPY");
  assertStringIncludes(message, "SELL / SHORT");
  assertStringIncludes(message, "150.125");
  assertStringIncludes(message, "149.925");
});

Deno.test("Unconfirmed TP2 is not fabricated", () => {
  const message = formatAlphaTelegramSignal({
    market: "CRYPTO", symbol: "ETHUSDT", direction: "LONG",
    entry: 2000, stop: 1980, target1: 2040, target2: null,
    entryTf: "15M", setupTf: "15M", structure: "Bullish BOS",
    pattern: "Doji", rayCount: 3, ema15: "BULLISH",
    ema1h: "BULLISH", ema4h: "BULLISH", signalTime: 1760000000000, rank: 3,
  }, 0.01);
  assertStringIncludes(message, "TP2:");
  assertStringIncludes(message, "Not confirmed");
});
