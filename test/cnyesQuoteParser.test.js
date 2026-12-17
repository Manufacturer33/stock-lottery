const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCnyesQuoteItem, parseIsoOrTwDate } = require('../server');

test('parseIsoOrTwDate handles YYYYMMDD, YYYY/MM/DD, and ROC dates', () => {
  assert.equal(parseIsoOrTwDate('20261217'), '2026-12-17');
  assert.equal(parseIsoOrTwDate('2026/12/17'), '2026-12-17');
  assert.equal(parseIsoOrTwDate('1151217'), '2026-12-17');
  assert.equal(parseIsoOrTwDate('115/12/17'), '2026-12-17');
});

test('parseCnyesQuoteItem parses TWS mainboard and TWG emerging stock quotes accurately', () => {
  const twsRaw = {
    '0': 'TWS:3706:STOCK',
    '6': 64,
    '11': 3.2,
    '21': 60.8,
    '200007': 1797485400 // 2026-12-17 13:30:00 Asia/Taipei
  };
  const tws = parseCnyesQuoteItem(twsRaw, '上市增資');
  assert.equal(tws.code, '3706');
  assert.equal(tws.price, 64);
  assert.equal(tws.isEmerging, false);
  assert.equal(tws.source, '上市即時');
  assert.equal(tws.quoteDate, '2026-12-17');
  assert.equal(tws.quoteTime, '13:30');

  const twgRaw = {
    '0': 'TWG:7883:STOCK',
    '6': 242.5,
    '11': 2.43,
    '21': 240.07,
    '200007': 1797490320, // 2026-12-17 14:52:00 Asia/Taipei
    '200013': 95169,
    '200067': 22974878
  };
  const twg = parseCnyesQuoteItem(twgRaw, '初上市');
  assert.equal(twg.code, '7883');
  assert.equal(twg.price, 242.5);
  assert.equal(twg.esbLatestPrice, 242.5);
  assert.equal(twg.esbAvgPrice, 241.41); // 22974878 / 95169
  assert.equal(twg.isEmerging, true);
  assert.equal(twg.source, '興櫃即時');
  assert.equal(twg.quoteDate, '2026-12-17');
  assert.equal(twg.quoteTime, '14:52');

  // Pre-trade fallback when last price is null/0 -> uses prevClose
  const noTradeRaw = {
    '0': 'TWG:7762:STOCK',
    '6': null,
    '21': 39.32,
    '200013': 0,
    '200067': 0
  };
  const noTrade = parseCnyesQuoteItem(noTradeRaw, '初上櫃');
  assert.equal(noTrade.price, 39.32);
  assert.equal(noTrade.esbAvgPrice, 39.32);
});
