# Top 10 Crypto + Forex scanner (prepared only)

- Crypto: Binance Spot USDT pairs ranked by 24-hour quoteVolume; top 10.
- Forex: BiQuote active six-letter FX pairs ranked by the sum of tickVolume across 96 completed 15-minute candles; top 10. This is an activity/liquidity proxy, not centralized FX traded volume.
- Forex candles: Yahoo Finance public chart feed, using 1mo, 1wk, 1d, 1h, 4h, 15m and 5m intervals.
- The Alpha Strategy is applied; Forex point size is 0.00001 (JPY pairs 0.001); Crypto point size is Binance tickSize.
- Qualified Crypto and Forex setups are saved to alpha_market_scan_candidates with status ready_for_telegram; each candidate includes a Telegram HTML message in details.telegramMessage using the user's approved market-specific branding. The scanner does not send Telegram messages yet.
- Existing alpha-auto-scanner and alpha-target-monitor are not changed.

Setup after review:
1. Apply migration supabase/migrations/202612070001_alpha_market_scanner.sql.
2. Deploy as a NEW function named alpha-global-market-scanner.
3. Use existing SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and alpha_monitor_secret_matches RPC.
4. Invoke with a valid Supabase JWT in Authorization: Bearer ... plus x-scan-key set to the existing scanner secret. POST body: {"market":"crypto"}, {"market":"forex"} or {"market":"all"}. Never put the service-role key in browser code.
5. Run one manual test per market before creating any cron schedule. Do not schedule it every 5 minutes until runtime, Yahoo freshness, provider limits and execution duration have been checked.

Caveats:
- BiQuote exposes only its own provider universe; it is not every global broker's Forex catalogue.
- Forex tickVolume is an activity proxy, not real centralized volume.
- Yahoo Finance is an unofficial public chart feed, can throttle or change without notice, and is indicative rather than an executable broker feed.
- The external market-provider endpoints and end-to-end scanner have not yet passed live runtime tests. Do not use live trading signals until both market scans are manually tested and data freshness is checked.
- No production deployment, migration, cron, Telegram message or existing scanner change is performed by this branch. The formatter has unit tests in the branch. Deno type-check/runtime CI and provider endpoint validation must pass before this is considered ready. Telegram sending remains disabled.
