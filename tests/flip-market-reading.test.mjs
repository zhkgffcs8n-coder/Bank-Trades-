import assert from 'node:assert/strict';
import test from 'node:test';
import {analysisEntry, createSpotTape, liveStructureTurn, observeStructureSetup, spotBookPressure} from '../src/flip-market-reading.mjs';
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

test('a live pullback turn can call either side before the contract reaches a 56% bid', () => {
  const flip = {candidate:'DOWN',confirmed:'DOWN',strongSince:0,held:120_000};
  const up = [{minutes:5,structure:{trend:'UP',zone:'discount'}}];
  const down = [
    {minutes:5,structure:{trend:'DOWN',zone:'discount'}},
    {minutes:15,structure:{trend:'DOWN',zone:'premium'}},
  ];
  const earlyUp = entryCall(book(14,84),flip,up,0,180_000,at,{turn:'UP'});
  assert.equal(earlyUp[0],'BUY UP');
  assert.equal(earlyUp[3],true);
  const earlyDown = entryCall(book(84,14),{...flip,candidate:'UP',confirmed:'UP'},down,0,180_000,at,{turn:'DOWN'});
  assert.equal(earlyDown[0],'BUY DOWN');
  assert.equal(earlyDown[3],true);
  assert.equal(entryCall(book(14,84),flip,up,-25,180_000,at,{turn:'UP'})[0],'WAIT');
  assert.equal(entryCall(book(14,77),flip,up,0,180_000,at,{turn:'UP'})[0],'WAIT');
  assert.equal(entryCall(book(14,84),flip,up,0,180_000,at,{turn:'DOWN'})[0],'WAIT');
});

test('live structure looks for an actual turn in fresh spot samples', () => {
  const steps = [100, 99, 98, 98.1, 98.5].map((price,i)=>({price,t:at-(4-i)*1000}));
  assert.equal(liveStructureTurn(steps,at),'UP');
  assert.equal(liveStructureTurn(steps.map(tick=>({...tick,price:200-tick.price})),at),'DOWN');
  assert.equal(liveStructureTurn(steps,at+2001),null);
  assert.equal(liveStructureTurn(steps.slice(1),at),null);
});

test('five-minute range premium maps to BUY DOWN only after a supported turn', () => {
  const quote = book(82, 16);
  const premium = [{minutes:5, structure:{trend:'RANGE',zone:'premium'}}];
  const flip = {candidate:'UP',confirmed:'UP',strongSince:0,held:120_000};
  assert.equal(entryCall(quote,flip,premium,0,180_000,at,{turn:'DOWN'})[0],'BUY DOWN');
  assert.equal(entryCall(quote,flip,premium,0,180_000,at,{turn:'UP'})[0],'WAIT');
  assert.equal(entryCall(quote,flip,premium,25,180_000,at,{turn:'DOWN'})[0],'WAIT');
  assert.equal(entryCall(book(73,16),flip,premium,0,180_000,at,{turn:'DOWN'})[0],'WAIT');

  const discount = [{minutes:5, structure:{trend:'RANGE',zone:'discount'}}];
  assert.equal(entryCall(book(16,82),flip,discount,0,180_000,at,{turn:'UP'})[0],'BUY UP');
});

test('observes the strong move, later pullback and 15m confirmation before calling either side', () => {
  const ticker = 'KXBTC15M-TEST';
  const chart = (side, fastZone, slowZone) => [
    {minutes:1,structure:{trend:'RANGE',zone:fastZone}},
    {minutes:5,structure:{trend:side,zone:'premium'}},
    {minutes:15,structure:{trend:'RANGE',zone:slowZone}},
  ];
  for (const side of ['UP','DOWN']) {
    const q = {...(side === 'UP' ? book(18,80) : book(80,18)), ticker};
    const lead = chart(side,'premium','premium');
    const pending = chart(side,'discount','discount');
    const confirmed = chart(side,'discount','premium');
    const flip = {candidate:null,strongSince:null};
    const a = observeStructureSetup(null,ticker,lead,at);
    assert.equal(a.pullbackAt,null);
    assert.equal(observeStructureSetup(a,ticker,pending,at).pullbackAt,null);
    assert.equal(entryCall(q,flip,lead,0,200_000,at,{sequence:a,turn:side})[0],'WAIT');
    const b = observeStructureSetup(a,ticker,pending,at+1000);
    assert.equal(b.pullbackAt,at+1000);
    assert.equal(entryCall(q,flip,pending,0,200_000,at+1000,{sequence:b,turn:side})[0],'WAIT');
    assert.equal(entryCall(q,flip,confirmed,0,200_000,at+2000,{sequence:b,turn:null})[0],'WAIT');
    const call = entryCall(q,flip,confirmed,0,200_000,at+2000,{sequence:b,turn:side});
    assert.equal(call[0],'BUY '+side);
    assert.doesNotMatch(call[1],/premium|discount/i);
    assert.equal(observeStructureSetup(b,'KXBTC15M-NEW',pending,at+2000).pullbackAt,null);
    assert.equal(observeStructureSetup(b,ticker,pending,at+241_000).pullbackAt,null);
  }
});
