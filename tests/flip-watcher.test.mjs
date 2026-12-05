import assert from 'node:assert/strict';
import test from 'node:test';
import {advancePosition, entryCall, observeFlip, observeReentry, readFlipBook, readFlipQuote, reviewPosition, signalDisplay, signalEstimate, signalReturn, startSignal} from '../src/flip-watcher.mjs';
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
  assert.deepEqual(frame(rows), {trend: 'UP', zone: 'discount', midpoint: 110});
  assert.equal(frame(rows.slice(1)), null);
});


test('a 1% ask can signal with depth and aligned evidence, then follows through to a latched sell', () => {
  const now = 125_000;
  const frames = [
    {minutes: 1, structure: {trend: 'UP'}},
    {minutes: 5, structure: {trend: 'UP', zone: 'discount'}},
    {minutes: 15, structure: {trend: 'DOWN', zone: 'equilibrium'}},
  ];
  const flip = {candidate: 'DOWN', confirmed: 'DOWN', held: 120_000};
  const cheap = {...quote(now, 0.75), UP: {bid: 0.75, ask: 1, askSize: 100}};
  const [action, reason, side, early] = entryCall(cheap, flip, frames, 21, 90_000, now);
  assert.equal(action, 'BUY UP');
  assert.notEqual(entryCall({...cheap, UP: {...cheap.UP, askSize: 0}}, flip, frames, 21, 90_000, now)[0], 'BUY UP');
  assert.notEqual(entryCall({...cheap, UP: {...cheap.UP, bid: 0.1}}, flip, frames, 21, 90_000, now)[0], 'BUY UP');
  assert.notEqual(entryCall(cheap, flip, frames, 0, 90_000, now)[0], 'BUY UP');
  const tracked = startSignal(cheap, side, reason, now, early);
  assert.equal(signalDisplay(tracked, cheap, flip, now).action, 'BUY UP');
  assert.equal(signalDisplay(tracked, {...cheap, UP: {...cheap.UP, ask: 1.1}}, flip, now).action, 'HOLD');
  assert.equal(signalDisplay(tracked, cheap, flip, now + 12_001).action, 'HOLD');
  advancePosition(tracked, quote(now + 13_000, 4), flip);
  advancePosition(tracked, quote(now + 14_000, 3.25), flip);
  assert.equal(signalDisplay(tracked, quote(now + 16_000, 6), flip, now + 16_000).action, 'TAKE PROFIT');
  assert.equal(tracked.exit.bid, 3.25);
});


test('bearish 5m and 15m structure becomes a buy call only with confirmation', () => {
  const now = 125_000;
  const frames = [
    {minutes: 5, structure: {trend: 'DOWN', zone: 'discount'}},
    {minutes: 15, structure: {trend: 'DOWN', zone: 'premium'}},
  ];
  const flip = {candidate: 'DOWN', confirmed: 'DOWN'};
  const qualified = entryCall(quote(now, 30), flip, frames, 0, 90_000, now);
  assert.equal(qualified[0], 'BUY DOWN');
  assert.doesNotMatch(qualified[1], /premium|discount/i);
  assert.equal(entryCall(quote(now, 30), flip, frames.slice(0, 1), 0, 90_000, now)[0], 'WAIT');
  const wide = {...quote(now, 30), DOWN: {bid: 68, ask: 74}};
  assert.equal(entryCall(wide, flip, frames, 0, 90_000, now)[0], 'WAIT');
  assert.equal(entryCall(quote(now, 30), flip, frames, 0, 30_000, now)[0], 'WAIT');
});


test('a fresh streamed book supplies both tradable sides and ignores late or crossed quotes', () => {
  const now = 100_000;
  const tick = {ticker: 'KXBTC15M-TEST', receivedAt: now, expiresAt: now + 300_000, yesBid: 0.75, noBid: 99};
  const streamed = readFlipBook(tick, now);
  assert.equal(streamed.UP.ask, 1);
  assert.equal(streamed.UP.hasAskLiquidity, true);
  assert.equal(streamed.DOWN.ask, 99.25);
  assert.equal(readFlipBook(tick, now + 1801), null);
  assert.equal(readFlipBook({...tick, yesBid: 2}, now), null);
});

test('return marks the live bid and locks to the exit bid when the watcher calls sell', () => {
  const signal = {entry: 20};
  assert.equal(signalReturn(signal, 25), 0.25);
  assert.equal(signalReturn(signal, 18), -0.1);
  assert.equal(signalReturn(signal, null), null);
  assert.equal(signalReturn({...signal, exit: {bid: 23}}, 27), 0.15);
});

test('a qualifying pullback can trigger before an unrelated 60-second flip timer completes', () => {
  const now = 125_000;
  const flip = {candidate:'UP', confirmed:'DOWN', strongSince:120_000, held:5000};
  const frames = [{minutes:5, structure:{trend:'UP', zone:'discount'}}];
  assert.equal(entryCall(quote(now, 70), flip, frames, null, 90_000, now)[0], 'BUY UP');
  assert.equal(entryCall(quote(now, 70), flip, [], null, 90_000, now)[0], 'WAIT');
});


test('late SOL-style confirmed flip is visible without issuing a buy at 99%', () => {
  const now = 125_000;
  const flip = {candidate:'DOWN', confirmed:'DOWN', flippedAt:now};
  const book = {ticker:'KXSOL15M-TEST', yesBid:0.5, noBid:98.5, receivedAt:now, expiresAt:now + 89_000};
  const [action, reason] = entryCall(readFlipBook(book, now), flip, [], null, 89_000, now);
  assert.equal(action, 'WAIT');
  assert.match(reason, /DOWN flip confirmed.*99\.5%/);
});

test('each signal tracks an estimated $20 entry and locks dollar P&L to its exit price', () => {
  const tracked = startSignal(quote(1000,18), 'UP', 'Purchase signal', 1000);
  assert.equal(tracked.entry,20);
  assert.equal(tracked.stake,20);
  assert.deepEqual(signalEstimate(tracked,25),{stake:20,rate:0.25,profit:5});
  assert.deepEqual(signalEstimate(tracked,18),{stake:20,rate:-0.1,profit:-2});
  assert.deepEqual(signalEstimate({...tracked,exit:{bid:23}},27),{stake:20,rate:0.15,profit:3});
  assert.equal(signalEstimate(tracked,null),null);
});

test('fast flip requires two fresh post-exit quotes on the opposite side of the same round', () => {
  const now = 10_000;
  for (const initialSide of ['UP', 'DOWN']) {
    const signal = {ticker:'BTC1', side:initialSide, at:now-1000, exit:{at:now,bid:54}};
    const snapshot = (at, bid=80) => ({
      ...quote(at, initialSide === 'UP' ? 98-bid : bid), close:now+120_000,
    });
    assert.equal(observeReentry(null,signal,snapshot(now)),null);
    const first = observeReentry(null,signal,snapshot(now+100));
    assert.equal(first.ready,false);
    assert.equal(observeReentry(first,signal,snapshot(now+100)).ready,false);
    assert.equal(observeReentry(first,signal,snapshot(now+200)).ready,false);
    assert.equal(observeReentry(first,signal,snapshot(now+500)).ready,true);
    assert.equal(observeReentry(first,signal,snapshot(now+500)).side,initialSide === 'UP' ? 'DOWN' : 'UP');
    assert.equal(observeReentry(first,signal,snapshot(now+4000)).ready,false);
    assert.equal(observeReentry(first,signal,snapshot(now+500,64)),null);
    assert.equal(observeReentry(first,signal,snapshot(now+500,94)),null);
    assert.equal(observeReentry(first,signal,{...snapshot(now+500),ticker:'BTC2'}),null);
    assert.equal(observeReentry(first,signal,{...snapshot(now+500),close:now+59_000}),null);
  }
});

test('a ZEC-style DOWN confirmation takes priority and exits an earlier UP call', () => {
  const now = 125_000, ticker = 'KXZEC15M-TEST';
  const market = {...quote(now, 28, ticker), close:now + 542_000};
  const flip = {candidate:'DOWN', confirmed:'DOWN', held:60_000, flippedAt:null};
  const frames = [
    {minutes:1,structure:{trend:'RANGE',zone:'equilibrium'}},
    {minutes:5,structure:{trend:'DOWN',zone:'premium'}},
    {minutes:15,structure:{trend:'RANGE',zone:'premium'}},
  ];
  const waiting = {ticker, side:'DOWN', pullbackAt:null};
  assert.equal(entryCall(market,flip,frames,37,542_000,now,{sequence:waiting})[0],'BUY DOWN');
  const wide = {...market, DOWN:{bid:market.DOWN.bid, ask:market.DOWN.bid + 8}};
  assert.equal(entryCall(wide,flip,frames,37,542_000,now,{sequence:waiting})[0],'WAIT');
  const prior = startSignal(quote(now - 15_000, 36, ticker),'UP','Earlier setup',now - 15_000,true);
  assert.equal(reviewPosition(prior,market,flip,'UP').action,'HOLD');
  assert.equal(advancePosition(prior,market,flip,'DOWN'),true);
  assert.equal(prior.exit.action,'EXIT');
  assert.match(prior.exit.reason,/DOWN held/);
  const opposedQuote = {...quote(now,70,ticker), close:market.close};
  const opposedFlip = {candidate:'UP', confirmed:'UP', held:60_000, flippedAt:now};
  assert.equal(entryCall(opposedQuote,opposedFlip,frames,37,542_000,now,{sequence:waiting})[0],'WAIT');
});

test('the ZEC market-structure rows can call DOWN on a range-low break without a timed quote flip', () => {
  const now = 125_000;
  const market = quote(now,28,'KXZEC15M-TEST');
  const flip = {candidate:'DOWN',confirmed:null,held:0,flippedAt:null};
  const frames = [
    {minutes:1, structure:{trend:'RANGE',zone:'discount',rangeLow:801,breakdown:true}},
    {minutes:5, structure:{trend:'DOWN',zone:'premium'}},
    {minutes:15, structure:{trend:'RANGE',zone:'premium'}},
  ];
  const next = entryCall(market,flip,frames,37,542_000,now,{turn:null});
  assert.equal(next[0],'BUY DOWN');
  assert.match(next[1],/broke below the 1m range/);
  assert.equal(entryCall(quote(now,70,'KXZEC15M-TEST'),flip,frames,37,542_000,now,{turn:'UP'})[0],'WAIT');
  const beforeBreak = [{...frames[0],structure:{...frames[0].structure,breakdown:false}},...frames.slice(1)];
  assert.equal(entryCall(market,flip,beforeBreak,37,542_000,now,{turn:null})[0],'WAIT');
});

test('completed one-minute spot context records a break below the prior range low', () => {
  const now = Date.parse('2026-12-05T20:00:00Z');
  const [previous,current] = [
    [now/1000-120,800,810,804,804,12],
    [now/1000-60,797,812,804,798,12],
  ];
  const [frame]=summarizeSpotCandles([previous,current],now).timeframes;
  assert.equal(frame.structure.trend,'RANGE');
  assert.equal(frame.structure.zone,'discount');
  assert.equal(frame.structure.rangeLow,800);
  assert.equal(frame.structure.breakdown,true);
});
