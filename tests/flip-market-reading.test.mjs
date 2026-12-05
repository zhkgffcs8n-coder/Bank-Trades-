import assert from 'node:assert/strict';
import test from 'node:test';
import {analysisEntry, createSpotTape, spotBookPressure} from '../src/flip-market-reading.mjs';
import {entryCall} from '../src/flip-watcher.mjs';

const at = 2_000_000;
const book = (up, down) => ({
  UP:{bid:up,ask:100-down,hasAskLiquidity:true},
  DOWN:{bid:down,ask:100-up,hasAskLiquidity:true},
});
const frames = (fast, mid, slow) => [
  {minutes:1, structure:{trend:fast}}, {minutes:5, structure:{trend:mid}},
  {minutes:15, structure:{trend:slow}},
];

test('strong buying pressure can trigger BUY UP during a mixed bearish range', () => {
  const quote = book(53, 45);
  const context = {five:13,fifteen:20,book:48};
  const structure = frames('DOWN', 'RANGE', 'DOWN');
  const call = entryCall(quote, {candidate:null,strongSince:null}, structure, null, 805_000, at, context);
  assert.equal(call[0], 'BUY UP');
  assert.match(call[1], /spot trend points the other way/);
  assert.equal(analysisEntry(quote, structure, {...context, book:-48}), null);
  assert.equal(analysisEntry(book(53, 37), structure, context), null);
});

test('selling pressure and ask-heavy spot depth can trigger BUY DOWN', () => {
  const context = {short:-30,book:-20};
  const structure = frames('DOWN', 'RANGE', 'DOWN');
  assert.equal(analysisEntry(book(44, 54), structure, context)[0], 'BUY DOWN');
  assert.equal(analysisEntry(book(44, 54), structure, {...context, short:-12}), null);
  assert.equal(analysisEntry(book(44, 54), structure, {...context, book:null}), null);
});

test('book pressure uses both valid, uncrossed spot sides', () => {
  const snapshot = {bids:[['99','3']],asks:[['101','1']]};
  assert.equal(Math.round(spotBookPressure(snapshot)), 49);
  assert.equal(spotBookPressure({bids:[['102','3']],asks:snapshot.asks}), null);
});

test('taker flow inverts the maker side, isolates coins and restarts after a sequence gap', () => {
  const tape = createSpotTape();
  const packet = (seq, time, trades) => ({sequence_num:seq,events:[{type:'update',trades:trades.map(([id,asset,side]) => ({
    trade_id:id,product_id:asset+'-USD',side,price:'100',size:'1',time:new Date(time).toISOString(),
  }))}]});
  tape.push(packet(1,at,[]),at);
  const trades = Array.from({length:10},(_,i)=>[String(i),'DOGE',i===0?'BUY':'SELL']);
  tape.push(packet(2,at+30_000,[...trades,trades[0],['eth','ETH','BUY']]),at+30_000);
  assert.equal(tape.summarize('DOGE',at+30_000)[30].delta,80);
  assert.equal(tape.summarize('ETH',at+30_000)[30],undefined);
  tape.push(packet(4,at+31_000,trades),at+31_000);
  assert.deepEqual(tape.summarize('DOGE',at+31_000),{});
});
