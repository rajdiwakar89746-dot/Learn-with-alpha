/* Learn With Alpha — Binance public crypto datafeed for TradingView Advanced Charts.
 * Read-only market data. No API key, broker connection, order routing, or user credentials.
 * Uses Binance public REST klines for history and public WebSocket kline streams for realtime.
 */
(function (root) {
  'use strict';

  const REST = 'https://data-api.binance.vision/api/v3';
  const WS = 'wss://data-stream.binance.vision/ws';
  const EXCHANGE = 'BINANCE';
  const SYMBOLS = [
    'BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'SOLUSDT', 'XRPUSDT',
    'ADAUSDT', 'DOGEUSDT', 'LTCUSDT', 'LINKUSDT', 'AVAXUSDT',
    'TRXUSDT', 'DOTUSDT', 'BCHUSDT', 'ETCUSDT', 'ATOMUSDT'
  ];
  const RESOLUTIONS = ['1', '3', '5', '15', '30', '60', '120', '240', '360', '480', '720', '1D', '1W', '1M'];
  const INTERVALS = {
    '1': '1m', '3': '3m', '5': '5m', '15': '15m', '30': '30m',
    '60': '1h', '120': '2h', '240': '4h', '360': '6h', '480': '8h',
    '720': '12h', '1D': '1d', '1W': '1w', '1M': '1M'
  };
  const subscribers = new Map();

  function cleanSymbol(value) {
    return String(value || '').toUpperCase().replace(/^BINANCE:/, '').replace(/[^A-Z0-9]/g, '');
  }

  function parseKline(k) {
    return {
      time: Number(k[0]),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5])
    };
  }

  function toBar(k) {
    return {
      time: Math.floor(k.time / 1000),
      open: k.open,
      high: k.high,
      low: k.low,
      close: k.close,
      volume: k.volume
    };
  }

  function symbolInfo(symbol) {
    return {
      ticker: EXCHANGE + ':' + symbol,
      name: symbol,
      description: symbol.replace('USDT', '') + ' / Tether',
      type: 'crypto',
      session: '24x7',
      timezone: 'Etc/UTC',
      exchange: EXCHANGE,
      listed_exchange: EXCHANGE,
      minmov: 1,
      pricescale: 100000000,
      has_intraday: true,
      has_daily: true,
      has_weekly_and_monthly: true,
      supported_resolutions: RESOLUTIONS,
      volume_precision: 6,
      data_status: 'streaming'
    };
  }

  function intervalSeconds(resolution) {
    if (resolution === '1D') return 86400;
    if (resolution === '1W') return 604800;
    if (resolution === '1M') return 2592000;
    return Math.max(60, Number(resolution) * 60 || 60);
  }

  function createBinanceDatafeed(options) {
    options = options || {};
    const fetchImpl = options.fetch || root.fetch.bind(root);
    const WebSocketImpl = options.WebSocket || root.WebSocket;
    const restBase = options.restBase || REST;
    const wsBase = options.wsBase || WS;

    function request(url) {
      return fetchImpl(url, { method: 'GET', headers: { Accept: 'application/json' } }).then(function (response) {
        if (!response.ok) throw new Error('Binance data request failed: HTTP ' + response.status);
        return response.json();
      });
    }

    function closeSubscription(uid) {
      const item = subscribers.get(uid);
      if (!item) return;
      subscribers.delete(uid);
      try { item.socket.close(); } catch (_) {}
    }

    return {
      onReady: function (callback) {
        setTimeout(function () {
          callback({
            supported_resolutions: RESOLUTIONS,
            supports_search: true,
            supports_group_request: false,
            supports_marks: false,
            supports_timescale_marks: false,
            supports_time: true
          });
        }, 0);
      },

      searchSymbols: function (userInput, exchange, symbolType, onResultReadyCallback) {
        const query = cleanSymbol(userInput);
        const results = SYMBOLS.filter(function (symbol) {
          return (!exchange || exchange === EXCHANGE) &&
            (!query || symbol.indexOf(query) !== -1 || symbol.replace('USDT', '').indexOf(query) !== -1);
        }).map(function (symbol) {
          return {
            symbol: symbol,
            full_name: EXCHANGE + ':' + symbol,
            description: symbol.replace('USDT', '') + ' / Tether',
            exchange: EXCHANGE,
            ticker: EXCHANGE + ':' + symbol,
            type: 'crypto'
          };
        });
        onResultReadyCallback(results);
      },

      resolveSymbol: function (symbolName, onSymbolResolvedCallback, onResolveErrorCallback) {
        const symbol = cleanSymbol(symbolName);
        if (SYMBOLS.indexOf(symbol) === -1) {
          onResolveErrorCallback('Unsupported Binance symbol: ' + symbol);
          return;
        }
        setTimeout(function () { onSymbolResolvedCallback(symbolInfo(symbol)); }, 0);
      },

      getBars: function (info, resolution, periodParams, onHistoryCallback, onErrorCallback) {
        const symbol = cleanSymbol(info.ticker || info.name);
        const interval = INTERVALS[resolution];
        if (SYMBOLS.indexOf(symbol) === -1 || !interval) {
          onErrorCallback('Unsupported symbol or timeframe');
          return;
        }
        const from = Number(periodParams.from);
        const to = Number(periodParams.to);
        const countBack = Math.min(1000, Math.max(1, Number(periodParams.countBack) || 500));
        const params = new URLSearchParams({ symbol: symbol, interval: interval, limit: String(countBack) });
        if (Number.isFinite(from) && from > 0) params.set('startTime', String(Math.floor(from * 1000)));
        if (Number.isFinite(to) && to > 0) params.set('endTime', String(Math.floor(to * 1000)));
        request(restBase + '/klines?' + params.toString()).then(function (rows) {
          const bars = rows.map(parseKline).filter(function (bar) {
            return Number.isFinite(bar.time) && Number.isFinite(bar.close) && bar.close > 0;
          }).map(toBar);
          onHistoryCallback(bars, { noData: bars.length === 0 });
        }).catch(function (error) {
          onErrorCallback(error && error.message ? error.message : 'Unable to load market history');
        });
      },

      subscribeBars: function (info, resolution, onRealtimeCallback, subscriberUID, onResetCacheNeededCallback) {
        const symbol = cleanSymbol(info.ticker || info.name);
        const interval = INTERVALS[resolution];
        if (SYMBOLS.indexOf(symbol) === -1 || !interval || !WebSocketImpl) {
          if (typeof onResetCacheNeededCallback === 'function') onResetCacheNeededCallback();
          return;
        }
        closeSubscription(subscriberUID);
        const socket = new WebSocketImpl(wsBase + '/' + symbol.toLowerCase() + '@kline_' + interval);
        const item = { socket: socket, lastTime: 0 };
        subscribers.set(subscriberUID, item);
        socket.onmessage = function (event) {
          try {
            const message = JSON.parse(event.data);
            const k = message && message.k;
            if (!k) return;
            const bar = {
              time: Number(k.t),
              open: Number(k.o),
              high: Number(k.h),
              low: Number(k.l),
              close: Number(k.c),
              volume: Number(k.v)
            };
            if (!Number.isFinite(bar.time) || !Number.isFinite(bar.close)) return;
            const seconds = Math.floor(bar.time / 1000);
            if (item.lastTime && seconds < item.lastTime) return;
            item.lastTime = seconds;
            onRealtimeCallback(toBar(bar));
          } catch (error) {
            if (typeof onResetCacheNeededCallback === 'function') onResetCacheNeededCallback();
          }
        };
        socket.onerror = function () {
          if (typeof onResetCacheNeededCallback === 'function') onResetCacheNeededCallback();
        };
      },

      unsubscribeBars: closeSubscription,

      getServerTime: function (callback) {
        request(restBase + '/time').then(function (data) {
          callback(Math.floor(Number(data.serverTime) / 1000));
        }).catch(function () { callback(Math.floor(Date.now() / 1000)); });
      },

      // Exposed only for diagnostics and deterministic teardown in tests.
      _closeAll: function () {
        Array.from(subscribers.keys()).forEach(closeSubscription);
      }
    };
  }

  root.createAlphaBinanceDatafeed = createBinanceDatafeed;
  if (typeof module !== 'undefined' && module.exports) module.exports = { createBinanceDatafeed: createBinanceDatafeed };
})(typeof window !== 'undefined' ? window : globalThis);
