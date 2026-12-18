import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../btc-lock-radar.js',import.meta.url),'utf8');
const cost=source.match(/function estimatedCost[^\n]+/)[0];
const status=source.slice(source.indexOf('const scalpEntryVisibleUntil='),source.indexOf('function showScalp('));
const display=source.slice(source.indexOf('function showScalp('),source.indexOf('function scalp(market'));
function harness(position,snapshot){
 const scalpLabel={textContent:''},scalpDetail={textContent:''},prices=[],voice=[];
 const context={positions:new Map([['BTC',position]]),scalpQuotes:new Map([['BTC',snapshot]]),selectedCoin:'BTC',
  scalpLabel,scalpDetail,scalpAction:{style:{},classList:{toggle(){}}},scalpIcon:{},scalpMotion:null,
  actionLooks:new Proxy({},{get:()=>['icon','black','white',null]}),
  btcScalpBookMaxAge:1800,
  window:{dispatchEvent:event=>voice.push(event)},
  CustomEvent:class {constructor(type,{detail}={}){this.type=type;this.detail=detail}},
  paintScalpPrices:(p,exit)=>prices.push({p,exit})};
 const show=runInNewContext('let sharedScalpCall,paintedScalpAction;'+cost+status+display+'\nshowScalp',context);
 return {show,scalpLabel,scalpDetail,prices,voice};
}
for(const exit of [null,'SELL FAST'])test('data wait retains '+(exit||'open call')+' and independent live bid',()=>{
 const position={ticker:'round',side:'down',entry:50,exit,exitBid:exit?37:undefined};
 const h=harness(position,{ticker:'round',at:Date.now(),expiresAt:Date.now()+60000,down:42});
 h.show('DATA WAIT · Spot evidence stale');
 assert.equal(h.scalpLabel.textContent,(exit?'SELL FAST DOWN':'HOLD DOWN')+' · 42.0% LIVE BID');
 assert.match(h.scalpDetail.textContent,/Called BUY DOWN at 50.0%/);
 assert.equal(h.prices.at(-1).exit,exit);
 assert.equal(position.exitBid,exit?37:undefined);
});
test('stale and different-round quotes never display as live',()=>{
 for(const snapshot of [{ticker:'round',at:Date.now()-31000,expiresAt:Date.now()+60000,up:61},{ticker:'next-round',at:Date.now(),expiresAt:Date.now()+60000,up:61}]){
  const h=harness({ticker:'round',side:'up',entry:50},snapshot);
  h.show('DATA WAIT · Quotes unavailable');
  assert.doesNotMatch(h.scalpLabel.textContent,/LIVE BID/);
  assert.match(h.scalpLabel.textContent,/HOLD UP/);
  assert.equal(h.prices.at(-1).exit,undefined);
  assert.equal(h.voice.at(-1).detail.risk,'stale');
  assert.equal(h.voice.at(-1).detail.bid,null);
 }
});

test('round rollover clears the expired call and both price boxes without a quote',()=>{
 const h=harness({ticker:'round',side:'down',entry:69,expiresAt:Date.now()-1},undefined);
 h.show('ROUND CLOSED · Waiting for the next BTC call');
 assert.equal(h.scalpLabel.textContent,'ROUND CLOSED');
 assert.equal(h.prices.at(-1).p,null);
 assert.equal(h.voice.at(-1).type,'banktrades:scalper-voice-reset');
 h.show('NO ENTRY · Waiting for aligned BTC momentum');
 assert.equal(h.scalpLabel.textContent,'NO ENTRY');
});

test('BTC buy call shows the called ask and the live bid',()=>{
 const ticker='KXBTC15M-TEST';
 const h=harness({ticker,side:'down',entry:49},{ticker,at:Date.now(),expiresAt:Date.now()+60000,
  isOrderBook:true,isStream:true,down:54});
 h.show('BUY DOWN 49.0% ASK · Entry call',null,ticker);
 assert.equal(h.scalpLabel.textContent,'BUY DOWN 49.0% ASK · 54.0% LIVE BID');
});

test('BTC take-profit banner shows the live bid with the original wording when quotes are polled',()=>{
 const ticker='KXBTC15M-TEST';
 const h=harness({ticker,side:'up',entry:59,exit:'TAKE PROFIT',exitBid:71},{
  ticker,at:Date.now(),expiresAt:Date.now()+60000,isOrderBook:true,up:73
 });
 h.show('TAKE PROFIT · Bid at exit signal 71.0%','up',ticker);
 assert.equal(h.scalpLabel.textContent,'TAKE PROFIT UP · 73.0% LIVE BID');
});

test('voice reports the active hold, live bid and risk only while the call is open',()=>{
 const ticker='KXBTC15M-TEST',expiresAt=Date.now()+60000;
 const position={ticker,side:'down',entry:49,expiresAt};
 const h=harness(position,{ticker,at:Date.now(),expiresAt,isOrderBook:true,down:54});
 h.show('HOLD DOWN',null,ticker,'watch',{ask:51,bid:50});
 const hold=h.voice.at(-1).detail;
 assert.equal(hold.stage,'hold');
 assert.equal(hold.risk,'watch');
 assert.equal(hold.bid,54);
 assert.equal(hold.target,58.8);
 assert.equal(hold.flip.side,'up');
 assert.equal(hold.flip.ask,51);
 assert.equal(hold.flip.target,61.2);
 assert.ok(hold.secondsLeft>0);
 position.exit='TAKE PROFIT';
 position.exitBid=54;
 h.show('TAKE PROFIT','down',ticker,'watch');
 assert.equal(h.voice.length,1);
});

test('spoken BTC targets include the price rule and fee gate',()=>{
 const voiceTarget=runInNewContext(cost+status+'\nbtcScalpVoiceTarget');
 assert.equal(voiceTarget(63),75.6);
 assert.equal(voiceTarget(67),80);
 assert.equal(voiceTarget(78),83.01);
 assert.equal(voiceTarget(99),null);
});


test('BTC official HOLD and TAKE PROFIT rendering keeps the original BUY IN ask visible',()=>{
 const branch=source.slice(source.indexOf('function scalp(market'),source.indexOf('// Each coin quote'));
 assert.match(branch,/paintScalpPrices\(official,official\.exit\)/);
});
