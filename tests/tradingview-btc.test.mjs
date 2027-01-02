import assert from 'node:assert/strict';
import test from 'node:test';
import { assessAlert, claimStrategySample, feedHistoryKey, liveScalperEvent, parseAlert, readAlertHistory, recordAlert, tradingViewEntryCheck } from '../netlify/functions/lib/tradingview-btc.mjs';

const close = 1_800_000_000_000;
const payload = { symbol: 'CRYPTO:BTCUSD', interval: '1S', candleCloseAt: close, direction: 'UP', bullScore: 6, bearScore: 3, open: 95000, high: 95010, low: 94990, close: 95005, volume: 1.25 };

test('accepts timestamped closed BTCUSD 1S alerts and rejects invalid inputs', () => {
  assert.equal(parseAlert(payload, close + 100).receivedAt, close + 100);
  assert.equal(parseAlert(payload, close + 100).high, 95010);
  assert.equal(parseAlert({ ...payload, high: 94900 }, close + 100), null);
  assert.equal(parseAlert({ ...payload, volume: -1 }, close + 100), null);
  assert.equal(parseAlert({ ...payload, interval: '5S' }, close), null);
  assert.equal(parseAlert({ ...payload, direction: 'DOWN' }, close), null);
  assert.equal(parseAlert(payload, close - 1), null);
  assert.equal(parseAlert(payload, close + 20_001), null);
});

test('checks round boundaries and distinguishes delivery delay from decision age', () => {
  const alert = parseAlert(payload, close + 100);
  assert.equal(assessAlert(alert, close, close + 900_000, close + 100).status, 'ROUND_MISMATCH');
  assert.equal(assessAlert(alert, close - 1000, close + 900_000, close + 20_001).status, 'STALE');
  const result = assessAlert(alert, close - 1000, close + 900_000, close + 250);
  assert.equal(result.status, 'FRESH');
  assert.equal(result.ageMs, 250);
  assert.equal(result.deliveryMs, 100);
});

test('concurrent writes cannot replace a newer alert with stale or duplicate data', async () => {
  const states = new Map();
  const store = {
    async getWithMetadata(key) { return states.get(key) ?? null; },
    async get(key) { return states.get(key)?.data ?? null; },
    async setJSON(key, data, options) {
      const prior = states.get(key) ?? null;
      if (prior ? prior.etag !== options.onlyIfMatch : !options.onlyIfNew) return { modified: false };
      states.set(key, { etag: String(Array.isArray(data) ? data.at(-1)?.candleCloseAt : data.candleCloseAt), data });
      return { modified: true };
    }
  };
  const earlier = parseAlert(payload, close);
  const later = parseAlert({ ...payload, candleCloseAt: close + 1000 }, close + 1000);
  await Promise.all([recordAlert(store, later), recordAlert(store, earlier)]);
  assert.equal(states.get('btc/latest').data.candleCloseAt, close + 1000);
  assert.ok((await readAlertHistory(store, close - 1)).length >= 1);
  assert.equal(feedHistoryKey, 'btc/candles');
  assert.equal(await recordAlert(store, later), false);
  assert.equal(await recordAlert(store, earlier), false);
});

test('one-second chart alerts do not increase the existing Pro Scalper sampling cadence', async () => {
  const states = new Map();
  const store = {
    async getWithMetadata(key) { return states.get(key) ?? null; },
    async setJSON(key, data, options) {
      const prior = states.get(key) ?? null;
      if (prior ? prior.etag !== options.onlyIfMatch : !options.onlyIfNew) return { modified: false };
      states.set(key, { etag: String(data), data });
      return { modified: true };
    }
  };
  assert.equal(await claimStrategySample(store, close), true);
  assert.equal(await claimStrategySample(store, close + 1000), false);
  assert.equal(await claimStrategySample(store, close + 13_999), false);
  assert.equal(await claimStrategySample(store, close + 14_000), true);
});

test('enabled entry check requires a fresh, same-round, agreeing signal and a Kalshi target', () => {
  const feed = { enabled: true, ticker: 'round-a', status: 'FRESH', direction: 'UP', candleCloseAt: close };
  assert.equal(tradingViewEntryCheck(feed, 'round-a', 'up', 64000, close + 100), null);
  assert.ok(tradingViewEntryCheck(feed, 'round-b', 'up', 64000, close + 100));
  assert.ok(tradingViewEntryCheck(feed, 'round-a', 'down', 64000, close + 100));
  assert.ok(tradingViewEntryCheck(feed, 'round-a', 'up', 0, close + 100));
  assert.ok(tradingViewEntryCheck(feed, 'round-a', 'up', 64000, close + 20001));
});


test('bridges only fresh server-generated BTC Pro Scalper entries to the live event schema', () => {
  const at = close + 1000;
  const position = { ticker: 'KXBTC15M-TEST', side: 'up', entry: 62.5, entryAt: at, exit: null };
  assert.deepEqual(liveScalperEvent(position, at + 100), {
    source: 'pro-scalper', ticker: position.ticker, side: 'up',
    stage: 'entry', action: 'BUY', entry: 62.5, at, expiresAt: at + 900_000
  });
  assert.equal(liveScalperEvent(position, at - 1), null);
  assert.equal(liveScalperEvent(position, at + 10_001), null);
  assert.equal(liveScalperEvent({ ...position, ticker: 'KXETH15M-TEST' }, at + 100), null);
});

test('bridges fresh BTC Pro Scalper exits and rejects unknown or stale exit states', () => {
  const at = close + 2000;
  const position = { ticker: 'KXBTC15M-TEST', side: 'down', entry: 48,
    entryAt: close + 1000, exit: 'EXIT · MOMENTUM REVERSED', exitBid: 61, exitAt: at };
  assert.deepEqual(liveScalperEvent(position, at + 100), {
    source: 'pro-scalper', ticker: position.ticker, side: 'down',
    stage: 'exit', action: 'EXIT', entry: 48, exitBid: 61, at, expiresAt: at + 900_000
  });
  assert.equal(liveScalperEvent(position, at + 10_001), null);
  assert.equal(liveScalperEvent({ ...position, exit: 'UNRECOGNIZED' }, at + 100), null);
  assert.equal(liveScalperEvent({ ...position, exitBid: 0 }, at + 100), null);
});


import { readFileSync } from 'node:fs';
import { deliverOfficialCall } from '../netlify/functions/lib/official-scalper-delivery.mjs';

test('official BTC call delivery polls retry pending trader work after the call ages out', async () => {
  const writes = [];
  const store = { async get() { return { userId: 'owner-1' }; } };
  const calls = [];
  const traderFactory = async () => ({
    db: { async setJSON(key, value) { writes.push({ key, value }); } },
    async accept(signal) { calls.push({ method: 'accept', signal }); return { status: 'ENTRY_SUBMITTED' }; },
    async tick() { calls.push({ method: 'tick' }); return { status: 'ARMED_WAITING', reason: 'KALSHI_HTTP_503' }; }
  });
  const expiredPosition = { ticker: 'KXBTC15M-TEST', side: 'up', entry: 62,
    entryAt: close + 1000, expiresAt: close + 901000, exit: null };
  const retry = await deliverOfficialCall('owner-1', expiredPosition, {
    store, traderFactory, now: () => close + 12000
  });
  assert.deepEqual(retry, { status: 'ARMED_WAITING', reason: 'KALSHI_HTTP_503' });
  assert.deepEqual(calls, [{ method: 'tick' }]);
  assert.equal(writes[0].value.stage, 'retry');
  assert.equal(writes[0].value.outcome, 'ARMED_WAITING');
});

test('official BTC entry call is accepted immediately when it is fresh', async () => {
  const store = { async get() { return { userId: 'owner-1' }; } };
  const calls = [];
  const traderFactory = async () => ({
    db: { async setJSON() {} },
    async accept(signal) { calls.push(signal); return { status: 'ENTRY_SUBMITTED' }; },
    async tick() { assert.fail('fresh official call must be accepted, not merely ticked'); }
  });
  const at = close + 1000;
  const position = { ticker: 'KXBTC15M-TEST', side: 'down', entry: 58,
    entryAt: at, expiresAt: at + 900000, exit: null };
  const result = await deliverOfficialCall('owner-1', position, {
    store, traderFactory, now: () => at + 100
  });
  assert.equal(result.status, 'ENTRY_SUBMITTED');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, 'BUY');
  assert.equal(calls[0].side, 'down');
});

test('the live BTC endpoint uses the retry-capable official delivery helper', () => {
  const endpoint = readFileSync(new URL('../netlify/functions/btc-scalper-call.mjs', import.meta.url), 'utf8');
  assert.match(endpoint, /deliverOfficialCall\(user\.id, position/);
  assert.match(endpoint, /traderFactory: createNetlifyTrader/);
});


test('TradingView webhook retries pending official execution on each fresh alert', () => {
  const webhook = readFileSync(new URL('../netlify/functions/tradingview-btc.mjs', import.meta.url), 'utf8');
  assert.match(webhook, /deliverOfficialCall\(owner\.userId, position/);
  assert.match(webhook, /traderFactory: createNetlifyTrader/);
  assert.doesNotMatch(webhook, /if \(!signal\) return/);
});


test('accepted Pro Scalper entries remain retryable until round expiry, not only 30 seconds', () => {
  const trader = readFileSync(new URL('../netlify/functions/lib/netlify-auto-trader.mjs', import.meta.url), 'utf8');
  assert.match(trader, /now-e\.receivedAt<=900000/);
  assert.match(trader, /Number\.isFinite\(e\.expiresAt\)&&now<e\.expiresAt/);
  assert.doesNotMatch(trader, /now-e\.receivedAt<=30000/);
});


test('BTC Pro Scalper strategy entries are forwarded instead of being suppressed by the shared-call adapter', () => {
  const radar = readFileSync(new URL('../btc-lock-radar.js', import.meta.url), 'utf8');
  const forward = radar.slice(radar.indexOf('function forwardOfficialScalperSignal'), radar.indexOf('function showScalp'));
  assert.doesNotMatch(forward, /if\s*\(position\?\.ticker\?\.startsWith\(['"]KXBTC15M-/);
  const strategy = radar.slice(radar.indexOf('function scalp(market'), radar.indexOf('const refresh'));
  assert.doesNotMatch(strategy, /Awaiting fresh TradingView BTC 1s server-authored Pro Scalper call/);
  assert.match(strategy, /forwardOfficialScalperSignal\(tracked,'entry','BUY'\)/);
});
