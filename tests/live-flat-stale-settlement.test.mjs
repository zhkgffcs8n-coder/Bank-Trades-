import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,reconcile} from '../src/live-execution.mjs';

function snapshotFor(intents, position, settlement) {
 const orders=intents.map((intent,index)=>({
  order_id:'order-'+index,client_order_id:intent.id,ticker:intent.ticker,
  status:'executed',fill_count_fp:'1.00'
 }));
 const fills=intents.map((intent,index)=>({
  fill_id:'fill-'+index,order_id:'order-'+index,ticker:intent.ticker,
  count_fp:'1.00',yes_price_dollars:'0.50',fee_cost:'0.00',
  action:intent.action,side:'yes',created_time:new Date().toISOString()
 }));
 return {complete:true,at:Date.now(),balanceCents:1000,orders,fills,
  positions:position?[{ticker:intents[0].ticker,position_fp:String(position)}]:[],
  settlements:settlement?[settlement]:[]};
}

test('historical settlement cannot mismatch a ticker whose current bot fills net to flat',()=>{
 const state=initialState(),ticker='KXBTC15M-TEST';
 state.intents=[
  {id:'buy-id',ticker,side:'up',action:'buy',qty:1,status:'RECONCILED'},
  {id:'sell-id',ticker,side:'up',action:'sell',qty:1,status:'RECONCILED'}
 ];
 const snapshot=snapshotFor(state.intents,0,{
  ticker,market_result:'yes',yes_count_fp:'1.00',no_count_fp:'0.00',
  revenue:100,fee_cost:'0.00',settled_time:new Date().toISOString()
 });
 assert.doesNotThrow(()=>reconcile(state,snapshot));
 assert.equal(state.intents[0].status,'RECONCILED');
 assert.equal(state.intents[1].status,'RECONCILED');
});

test('settlement quantity mismatch still blocks a genuinely open bot position',()=>{
 const state=initialState(),ticker='KXBTC15M-TEST';
 state.intents=[{id:'buy-id',ticker,side:'up',action:'buy',qty:1,status:'RECONCILED'}];
 const snapshot=snapshotFor(state.intents,1,{
  ticker,market_result:'yes',yes_count_fp:'2.00',no_count_fp:'0.00',
  revenue:200,fee_cost:'0.00',settled_time:new Date().toISOString()
 });
 assert.throws(()=>reconcile(state,snapshot),/SETTLEMENT_MISMATCH/);
});
