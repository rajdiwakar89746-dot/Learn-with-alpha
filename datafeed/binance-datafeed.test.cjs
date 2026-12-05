const assert = require('node:assert/strict');
const { createBinanceDatafeed } = require('./binance-datafeed.js');

class MockSocket {
  constructor(url) { this.url = url; this.closed = false; MockSocket.last = this; }
  close() { this.closed = true; }
  emit(data) { this.onmessage({ data: JSON.stringify(data) }); }
}

async function main() {
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(url);
    if (url.includes('/klines?')) {
      return { ok: true, json: async () => [[1700000000000, '36000', '36100', '35900', '36050', '12.5']] };
    }
    if (url.endsWith('/time')) return { ok: true, json: async () => ({ serverTime: 1700000000000 }) };
    throw new Error('Unexpected URL: ' + url);
  };
  const feed = createBinanceDatafeed({ fetch: fakeFetch, WebSocket: MockSocket });

  const config = await new Promise(resolve => feed.onReady(resolve));
  assert(config.supported_resolutions.includes('15'));
  assert.equal(config.supports_search, true);

  const search = await new Promise(resolve => feed.searchSymbols('BTC', 'BINANCE', 'crypto', resolve));
  assert.equal(search[0].ticker, 'BINANCE:BTCUSDT');

  const info = await new Promise((resolve, reject) => feed.resolveSymbol('BINANCE:BTCUSDT', resolve, reject));
  assert.equal(info.name, 'BTCUSDT');

  const history = await new Promise((resolve, reject) => feed.getBars(info, '1', { from: 1699999900, to: 1700000100, countBack: 10 }, (bars, meta) => resolve({ bars, meta }), reject));
  assert.equal(history.bars.length, 1);
  assert.equal(history.bars[0].time, 1700000000);
  assert.equal(history.bars[0].close, 36050);
  assert.equal(history.meta.noData, false);

  let realtime;
  feed.subscribeBars(info, '1', bar => { realtime = bar; }, 'sub-1');
  MockSocket.last.emit({ k: { t: 1700000060000, o: '36050', h: '36150', l: '36000', c: '36100', v: '3.2' } });
  assert.equal(realtime.time, 1700000060);
  assert.equal(realtime.close, 36100);
  feed.unsubscribeBars('sub-1');
  assert.equal(MockSocket.last.closed, true);

  const serverTime = await new Promise(resolve => feed.getServerTime(resolve));
  assert.equal(serverTime, 1700000000);
  assert(calls.length >= 2);
  feed._closeAll();
  process.stdout.write('PASS: config, search, resolve, history mapping, realtime mapping, unsubscribe, server time\\n');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
