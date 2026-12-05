# Learn With Alpha — Binance Datafeed Prototype

This folder contains a read-only market-data adapter intended for the TradingView Advanced Charts Datafeed API.

## Current scope

- Public Binance Spot market data; no API key or broker credentials.
- Historical OHLCV candles through Binance's public REST API.
- Realtime kline updates through Binance's public WebSocket stream.
- Search/resolve for a small initial whitelist of USDT crypto pairs.
- No order placement, exchange account connection, or real-money trading.
- No chart layout/drawing persistence is required for the initial analysis-only version.

## Files

- `binance-datafeed.js`: browser-side Advanced Charts datafeed adapter.
- `binance-datafeed.test.cjs`: deterministic smoke tests using mocked REST and WebSocket responses.

## Local smoke test

Run:

```sh
node datafeed/binance-datafeed.test.cjs
```

The smoke test validates the adapter contract and candle conversion without contacting an exchange.

## Live integration requirements

1. Obtain TradingView Advanced Charts access and use only the official library files delivered through TradingView's private repository.
2. Load `binance-datafeed.js` from the app and pass `createAlphaBinanceDatafeed()` as the chart widget's `datafeed` option.
3. Confirm the selected Binance public endpoints and WebSocket are reachable from the deployed browser and permitted for the intended use.
4. Run live checks for historical candles, current candle updates, reconnect behavior, symbol changes, and supported resolutions.
5. Review Binance market-data terms and geographic availability before public release.

## Important limitations

- This is a prototype adapter, not yet connected to the website's Advanced Charts widget.
- The development environment could not reach Binance's network endpoints during this preparation, so live exchange connectivity has not been verified here.
- Binance public market data is not a guaranteed unlimited or SLA-backed service. Rate limits, outages, regional restrictions, and exchange terms apply.
- This adapter does not provide equities, NSE/BSE data, TradingView widgets, or broker/demo order execution.
