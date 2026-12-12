import test from 'node:test';
import assert from 'node:assert/strict';
import { advancePolymarketCall } from '../src/polymarket-call.mjs';

test('new Polymarket calls are restricted to 14:00–11:00 remaining; existing calls still exit later', () => {
  const base = {
    ticker: 'btc-updown-15m-123', at: 1000, now: 1000, end: 840000, decision: 'UP',
    quotes: { up: { bid: 59, ask: 60 }, down: { bid: 40, ask: 41 } },
  };
  assert.equal(advancePolymarketCall(null, { ...base, end: 900000 }), null, 'too early, more than 14 minutes remain');
  assert.equal(advancePolymarketCall(null, { ...base, now: 180001, at: 180001 }), null, 'too late, fewer than 11 minutes remain');
  const bought = advancePolymarketCall(null, base);
  assert.equal(bought.entry, 60);
  const restored = JSON.parse(JSON.stringify(bought));
  assert.equal(advancePolymarketCall(restored, { ...base, decision: 'SKIP' }), restored);
  assert.equal(advancePolymarketCall(restored, {
    ...base, now: 16000, quotes: { ...base.quotes, up: { bid: 50, ask: 51 } },
  }), restored);
  const exited = advancePolymarketCall(restored, {
    ...base, at: 2000, now: 2000, quotes: { up: { bid: 74, ask: 75 }, down: { bid: 25, ask: 26 } },
  });
  assert.equal(exited.exit, 'TAKE PROFIT');
  assert.equal(exited.exitBid, 74);
  const opposite = { ...base, at: 3000, now: 3000, decision: 'DOWN' };
  const watch = advancePolymarketCall(exited, opposite);
  assert.equal(watch.exit, 'TAKE PROFIT');
  assert.equal(advancePolymarketCall(watch, opposite), watch);
  const reset = advancePolymarketCall(watch, { ...opposite, at: 4000, now: 4000, decision: 'SKIP' });
  assert.equal(reset.flipWatchAt, null);
  assert.equal(advancePolymarketCall(watch, { ...opposite, at: 5000, now: 5000 }).side, 'down');
  assert.equal(advancePolymarketCall(exited, { ...base, ticker: 'new-round', decision: 'SKIP' }), null);
});

test('Polymarket buys and flips require a 40–80% entry ask', () => {
  const ticker = 'btc-updown-15m-123';
  const exited = { ticker, side: 'up', entry: 60, exit: 'TAKE PROFIT', updatedAt: 1000 };
  for (const ask of [1, 10, 39.99, 40, 80, 80.01, 90]) {
    const input = {
      ticker, at: 2000, now: 2000, end: 840000, decision: 'DOWN',
      quotes: { up: { bid: 100 - ask, ask: 100 - ask + .1 }, down: { bid: ask - .1, ask } },
    };
    const eligible = ask >= 40 && ask <= 80;
    assert.equal(advancePolymarketCall(null, input)?.entry, eligible ? ask : undefined);
    const watch = advancePolymarketCall(exited, input);
    assert.equal(watch.flipWatchAt, eligible ? 2000 : undefined);
    const flip = advancePolymarketCall(watch, { ...input, at: 3000, now: 3000 });
    assert.equal(flip.side, eligible ? 'down' : 'up');
  }
});

test('live Polymarket BTC uses fresh TradingView direction and Polymarket execution prices', () => {
  const end = 900000;
  const at = 65000;
  const quotes = { up: { bid: 58, ask: 60 }, down: { bid: 39, ask: 41 } };
  const live = { coin: 'BTC', feeRate: .05, tradingView: { status: 'FRESH', direction: 'UP', candleCloseAt: at }, coinbase: { t: at, price: 65000 } };
  const input = { ticker: 'btc-updown-15m-0', end, at, now: at, quotes, decision: 'DOWN', live };
  assert.equal(advancePolymarketCall(null, { ...input, now: 86000, at: 86000 }), null);
  const bought = advancePolymarketCall(null, input);
  assert.equal(bought.side, 'up');
  assert.equal(bought.entry, 60);
  assert.equal(advancePolymarketCall(bought, {
    ...input, quotes: { up: { bid: 50, ask: 51 }, down: { bid: 49, ask: 50 } },
  }).exit, null);
  assert.equal(advancePolymarketCall(bought, {
    ...input, quotes: { up: { bid: 73, ask: 74 }, down: { bid: 26, ask: 27 } },
  }).exit, 'TAKE PROFIT');
});


test('live Polymarket entries require fresh Coinbase spot confirmation', () => {
 const base={ticker:'btc-updown-15m-0',at:65000,now:65000,end:900000,quotes:{up:{bid:58,ask:60},down:{bid:39,ask:41}},decision:'UP',live:{coin:'BTC',feeRate:.05,tradingView:{status:'FRESH',direction:'UP',candleCloseAt:65000},coinbase:{t:65000,price:65000}}};
 assert.equal(advancePolymarketCall(null,{...base,live:{...base.live,coinbase:null}}),null);
 assert.equal(advancePolymarketCall(null,{...base,live:{...base.live,coinbase:{t:40000,price:65000}}}),null);
 assert.equal(advancePolymarketCall(null,base).side,'up');
});
