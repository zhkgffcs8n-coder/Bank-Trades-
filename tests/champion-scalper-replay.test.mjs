import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {replayChampionScalper} from '../src/champion-scalper-replay.mjs';

const source=readFileSync(new URL('../btc-lock-radar.js',import.meta.url),'utf8');

test('BTC dashboard displays only the server-authoritative Pro Scalper call',()=>{
 const start=source.indexOf('function scalp(market');
 const end=source.indexOf('// Each coin quote is delivered immediately',start);
 const scalp=source.slice(start,end);
 const now=Date.now(),positions=new Map(),shown=[],forwarded=[],paintedPrices=[];
 const browser=runInNewContext(scalp+'\nscalp',{
  selectedCoin:'BTC',positions,scalpNow:()=>now,
  showScalp:(message,side,ticker)=>shown.push({message,side,ticker}),
  forwardOfficialScalperSignal:(...args)=>forwarded.push(args),
  paintScalpPrices:(...args)=>paintedPrices.push(args)
 });
 const market={ticker:'KXBTC15M-TEST',close_time:new Date(now+600000).toISOString()};
 browser(market,600,'up',true,{up:{ask:62,bid:60},down:{ask:40,bid:38}});
 assert.match(shown.at(-1).message,/Official Pro Scalper is evaluating/);
 assert.equal(positions.size,0);
 assert.equal(forwarded.length,0);
 const entry={ticker:market.ticker,side:'up',entry:62,entryAt:now,expiresAt:now+600000,exit:null};
 positions.set('BTC',entry);
 browser(market,600,'down',true,{up:{ask:62,bid:60},down:{ask:40,bid:38}});
 assert.match(shown.at(-1).message,/HOLD UP · Following the official Pro Scalper call/);
 assert.equal(shown.at(-1).side,null);
 assert.equal(forwarded.length,0);
 assert.equal(paintedPrices.at(-1)[0],entry);
 assert.equal(paintedPrices.at(-1)[1],null);
 const exit={...entry,exit:'TAKE PROFIT',exitBid:75,exitAt:now+1000};
 positions.set('BTC',exit);
 browser(market,599,'down',true,{up:{ask:62,bid:60},down:{ask:40,bid:38}});
 assert.match(shown.at(-1).message,/TAKE PROFIT · Following the official Pro Scalper call/);
 assert.equal(shown.at(-1).side,'up');
 assert.equal(forwarded.length,0);
 assert.equal(paintedPrices.at(-1)[0],exit);
 assert.equal(paintedPrices.at(-1)[1],'TAKE PROFIT');
});

test('server Pro Scalper replay locks one direction and preserves its terminal exit',()=>{
 const ticker='KXBTC15M-TEST';
 const first={ticker,secondsLeft:700,side:'up',strong:true,quotes:{up:{ask:62,bid:60},down:{ask:40,bid:38}},exitPolicy:'confirmed-reversal'};
 const entered=replayChampionScalper(first);
 assert.equal(entered.action,'BUY UP');
 const opposite={...first,side:'down',quotes:{up:{ask:62,bid:61},down:{ask:40,bid:39}}};
 const held=replayChampionScalper(opposite,entered.position);
 assert.equal(held.action,'HOLD UP');
 assert.equal(held.position.side,'up');
 const exit=replayChampionScalper({...opposite,secondsLeft:600,quotes:{up:{ask:62,bid:80},down:{ask:20,bid:19}}},entered.position);
 assert.equal(exit.action,'TAKE PROFIT UP');
 assert.equal(exit.position.exit,'TAKE PROFIT');
});
