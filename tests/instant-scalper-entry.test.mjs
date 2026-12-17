import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../btc-lock-radar.js',import.meta.url),'utf8');
test('official entry is forwarded immediately without waiting for an exit bid',async()=>{
 const start=source.indexOf('function forwardOfficialScalperSignal(');
 const end=source.indexOf('\nfunction showScalp(',start);
 assert.ok(start>=0&&end>start);
 const helper=source.slice(start,end);
 const sent=[],events=[];
 const context={
  fetch:async(url,options)=>{sent.push({url,body:JSON.parse(options.body)});return {json:async()=>({status:'ENTRY_SUBMITTED'})};},
  Date,Map,scalpNow:()=>Date.now(),window:{location:{origin:'https://site.test'},dispatchEvent:event=>events.push(event)},
  CustomEvent:class{constructor(type,{detail}){this.type=type;this.detail=detail;}}
 };
 const forward=runInNewContext('const lastKaibotSignalAt=new Map();'+helper+';forwardOfficialScalperSignal',context);
 const at=Date.now(),position={ticker:'KXBTC15M-TEST',side:'down',entry:54,entryAt:at};
 forward(position,'entry','BUY');
 await new Promise(resolve=>setTimeout(resolve,0));
 assert.equal(sent.length,1);
 assert.equal(sent[0].url,'/.netlify/functions/netlify-auto-trader-control');
 assert.deepEqual(sent[0].body.signal,{source:'pro-scalper',ticker:position.ticker,side:'down',
  stage:'entry',action:'BUY',entry:54,at});
 assert.equal(events[0].detail.outcome,'ENTRY_SUBMITTED');
});

test('both shared BTC and non-BTC strategy decisions call the execution bridge at entry creation',()=>{
 const shared=source.slice(source.indexOf('function applySharedBtcCall'),source.indexOf('async function refreshSharedBtcCall'));
 const regular=source.slice(source.indexOf('function scalp(market'),source.indexOf('// Each coin quote is delivered immediately'));
 assert.match(shared,/positions\.set\('BTC',position\);\s*persistScalpPosition\('BTC',position,[^;]+;\s*if\(!sameRound\)\{\s*\/\/ Forward the official entry immediately[\s\S]*?forwardOfficialScalperSignal\(position,'entry','BUY'\)/);
 assert.match(regular,/entered=true;[\s\S]*?forwardOfficialScalperSignal\(tracked,'entry','BUY'\)/);
});

test('official exit events still require a valid executable bid',()=>{
 const start=source.indexOf('function forwardOfficialScalperSignal(');
 const end=source.indexOf('\nfunction showScalp(',start);
 const helper=source.slice(start,end);
 assert.match(helper,/stage==='exit'&&\(!Number\.isFinite\(bid\)/);
 assert.match(helper,/stage==='exit'\?\{exitBid:bid\}:\{\}/);
});

test('fresh Kalshi 429 responses receive bounded same-signal retries',()=>{
 assert.match(source,/result\.status==='ARMED_WAITING'&&\['KALSHI_HTTP_429','ENTRY_QUOTE_UNAVAILABLE'\]\.includes\(result\.reason\)/);
 assert.match(source,/attempts<4&&Date\.now\(\)-signal\.at<8500/);
});

test('BTC TradingView entry gate accepts the requested 1–99% ask range and retains spread protection',()=>{
 const start=source.indexOf('function scalp(market');
 const end=source.indexOf('// Each coin quote is delivered immediately',start);
 const logic=source.slice(start,end);
 assert.match(logic,/if\(ask<1\|\|ask>99\|\|ask-bid>3\)/);
 assert.match(logic,/Requires 1–99% ask and spread ≤3 pts/);
});
