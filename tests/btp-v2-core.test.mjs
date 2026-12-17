import test from 'node:test';
import assert from 'node:assert/strict';
import {initialV2State,classifyExchangeFlat,assertV2CanStart} from '../src/btp-v2-core.mjs';
const snap=(overrides={})=>({complete:true,at:Date.now(),positions:[],orders:[],...overrides});
test('v2 state is isolated and stopped by default',()=>{const s=initialV2State();assert.equal(s.enabled,false);assert.equal(s.stopped,true);assert.deepEqual(s.intents,[]);assert.deepEqual(s.positions,[]);});
test('flat requires a fresh complete zero-position and zero-resting-order snapshot',()=>{assert.equal(classifyExchangeFlat(snap()).flat,true);assert.equal(classifyExchangeFlat({...snap(),at:Date.now()-11000}).verified,false);assert.equal(classifyExchangeFlat(snap({complete:false})).verified,false);});
test('nonzero exchange position blocks flat status',()=>{const r=classifyExchangeFlat(snap({positions:[{ticker:'BTC-ROUND',position_fp:'1.00'}]}));assert.equal(r.flat,false);assert.equal(r.reason,'EXCHANGE_EXPOSURE_PRESENT');});
test('resting order blocks flat status',()=>{const r=classifyExchangeFlat(snap({orders:[{ticker:'BTC-ROUND',order_id:'o1',status:'resting'}]}));assert.equal(r.flat,false);});
test('start gate refuses unless exchange flat is verified',()=>{const s=initialV2State();assert.throws(()=>assertV2CanStart({state:s,snapshot:snap({positions:[{ticker:'BTC-ROUND',position_fp:'1'}]})}),/EXCHANGE_EXPOSURE_PRESENT/);assert.equal(assertV2CanStart({state:s,snapshot:snap()}),true);});

test('manual exit is recognized immediately from fresh complete Kalshi flat snapshot',async()=>{
 const {reconcileV2ManualCloses}=await import('../src/btp-v2-core.mjs');
 const state=initialV2State();state.positions=[{ticker:'BTC-ROUND',status:'open',quantity:2}];
 const result=reconcileV2ManualCloses(state,snap(),Date.now());
 assert.equal(result.closed.length,1);assert.equal(result.state.positions[0].status,'closed');
 assert.equal(result.state.positions[0].closeReason,'MANUAL_OR_EXTERNAL_EXIT_CONFIRMED');
 assert.equal(result.state.manualClosures[0].exitPriceCents,null);
});
test('manual close does not trigger while exchange position or resting order remains',async()=>{
 const {reconcileV2ManualCloses}=await import('../src/btp-v2-core.mjs');
 const state=initialV2State();state.positions=[{ticker:'BTC-ROUND',status:'open',quantity:2}];
 const live=snap({positions:[{ticker:'BTC-ROUND',position_fp:'1.00'}]});
 assert.equal(reconcileV2ManualCloses(state,live).closed.length,0);
 const resting=snap({orders:[{ticker:'BTC-ROUND',status:'resting'}]});
 assert.equal(reconcileV2ManualCloses(state,resting).closed.length,0);
 assert.equal(state.positions[0].status,'open');
});
test('manual close requires fresh complete exchange evidence',async()=>{
 const {reconcileV2ManualCloses}=await import('../src/btp-v2-core.mjs');
 const state=initialV2State();state.positions=[{ticker:'BTC-ROUND',status:'open',quantity:2}];
 assert.throws(()=>reconcileV2ManualCloses(state,{...snap(),complete:false}),/FRESH_COMPLETE_SNAPSHOT_REQUIRED/);
});
