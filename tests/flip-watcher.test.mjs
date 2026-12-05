import assert from 'node:assert/strict';
import test from 'node:test';
import {observeFlip, readFlipQuote, reviewPosition} from '../src/flip-watcher.mjs';
import {summarizeSpotCandles} from '../netlify/functions/spot-timeframes.mjs';

const quote = (at, up, ticker = 'BTC1') => ({
  at, ticker, UP: {bid: up, ask: up + 2}, DOWN: {bid: 98 - up, ask: 100 - up},
});

test('a reversal must hold 65% for a full minute of fresh quotes', () => {
  let flip;
  for (let at = 0; at <= 60_000; at += 1000) flip = observeFlip(flip, quote(at, 70));
  assert.equal(flip.confirmed, 'UP');
  flip = observeFlip(flip, quote(61_000, 42));
  assert.equal(flip.candidate, 'DOWN');
  assert.equal(flip.strongSince, null);
  for (let at = 62_000; at < 122_000; at += 1000) flip = observeFlip(flip, quote(at, 30));
  assert.equal(flip.confirmed, 'UP');
  flip = observeFlip(flip, quote(122_000, 30));
  assert.equal(flip.confirmed, 'DOWN');
  assert.equal(flip.flippedAt, 122_000);
});

test('gaps, threshold breaks and new tickers reset the running timer', () => {
  let flip = observeFlip(undefined, quote(1, 70));
  flip = observeFlip(flip, quote(6000, 70));
  assert.equal(flip.held, 0);
  flip = observeFlip(flip, quote(7000, 64));
  assert.equal(flip.strongSince, null);
  flip = observeFlip(flip, quote(8000, 70));
  flip = observeFlip(flip, quote(9000, 70, 'BTC2'));
  assert.equal(flip.held, 0);
});

test('position guard uses the held side bid, with independent take profit and exit rules', () => {
  const fill = {ticker: 'BTC1', side: 'UP', peak: 76, follow: 70, trail: 8, entry: 45, count: 10, fees: 0, stop: 20, target: 85};
  const flip = {confirmed: 'UP', held: 60_000};
  assert.equal(reviewPosition(fill, quote(1, 73), flip).action, 'HOLD');
  assert.equal(reviewPosition(fill, quote(1, 68), flip).action, 'TAKE PROFIT');
  assert.equal(reviewPosition({...fill, peak: 60}, quote(1, 40), flip).action, 'EXIT WATCH');
  assert.equal(reviewPosition(fill, quote(1, 32), {confirmed: 'DOWN', held: 60_000}).action, 'EXIT');
  assert.equal(reviewPosition(fill, quote(1, 0), flip).action, 'NO CASH-OUT BID');
  assert.equal(reviewPosition(fill, quote(1, 20, 'BTC2'), flip).action, 'ROUND CLOSED');
});

test('live quote parser rejects stale data and crossed complementary prices', () => {
  const now = Date.parse('2026-12-05T20:00:00Z');
  const row = {asset: 'BTC', available: true, quote_received_at: new Date(now).toISOString(),
    market: {ticker: 'KXBTC15M-TEST', close_time: new Date(now + 30_000).toISOString(),
      yes_bid_dollars: '0.6550', yes_ask_dollars: '0.6600', no_bid: 34, no_ask: 35}};
  assert.equal(readFlipQuote(row, now).UP.bid, 65.5);
  assert.equal(readFlipQuote(row, now + 5001), null);
  assert.equal(readFlipQuote({...row, market: {...row.market, no_bid: 35}}, now), null);
});

test('structure uses complete aligned candles and reports a pullback below the midpoint', () => {
  const now = Date.parse('2026-12-05T20:00:00Z');
  const rows = Array.from({length: 10}, (_, i) => [
    now / 1000 - (10 - i) * 60, i < 5 ? 100 : 105, i < 5 ? 110 : 120, 106, 106, 1,
  ]);
  rows.push([now / 1000, 4, 500, 50, 500, 1]);
  const frame = candles => summarizeSpotCandles(candles, now).timeframes.find(item => item.minutes === 5).structure;
  assert.deepEqual(frame(rows), {trend: 'UP', zone: 'discount'});
  assert.equal(frame(rows.slice(1)), null);
});
