import test from 'node:test';
import assert from 'node:assert/strict';
import {accountRisk} from '../src/live-accounting.mjs';

test('verified-flat archive cutoff prevents stale settlement mismatch from blocking risk calculation',()=>{
 const now=Date.now(),day=new Date(now).toISOString().slice(0,10);
 const state={
  intents:[],
  archivedIntents:[{id:'old-intent',orderId:'old-order',ticker:'KXBTC15M-OLD',side:'up',action:'buy',qty:1,status:'RECONCILED'}],
  riskArchiveCutoffAt:now,
  risk:{day,dailyLossCents:125,openCostCents:0,open:[]}
 };
 const snapshot={
  complete:true,at:now,positions:[],orders:[],
  fills:[{fill_id:'fill-1',order_id:'old-order',ticker:'KXBTC15M-OLD',count_fp:'1.00',yes_price_dollars:'0.50',fee_cost:'0.00',created_time:new Date(now-1000).toISOString()}],
  settlements:[{ticker:'KXBTC15M-OLD',market_result:'yes',yes_count_fp:'0.00',no_count_fp:'0.00',revenue:0,fee_cost:'0.00',settled_time:new Date(now-500).toISOString()}]
 };
 const risk=accountRisk(state,snapshot,now);
 assert.deepEqual(risk.open,[]);
 assert.equal(risk.openCostCents,0);
 assert.equal(risk.dailyLossCents,125);
});

test('without an exchange-verified flat archive cutoff, settlement mismatches still fail closed',()=>{
 const now=Date.now();
 const state={intents:[],archivedIntents:[{id:'old-intent',orderId:'old-order',ticker:'KXBTC15M-OLD',side:'up',action:'buy',qty:1,status:'RECONCILED'}]};
 const snapshot={fills:[{fill_id:'fill-1',order_id:'old-order',ticker:'KXBTC15M-OLD',count_fp:'1.00',yes_price_dollars:'0.50',fee_cost:'0.00',created_time:new Date(now-1000).toISOString()}],
  settlements:[{ticker:'KXBTC15M-OLD',market_result:'yes',yes_count_fp:'0.00',no_count_fp:'0.00',revenue:0,fee_cost:'0.00',settled_time:new Date(now-500).toISOString()}]};
 assert.throws(()=>accountRisk(state,snapshot,now),/SETTLEMENT_MISMATCH/);
});
