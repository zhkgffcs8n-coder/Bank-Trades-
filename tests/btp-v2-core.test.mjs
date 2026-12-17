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

test('continuous session scans rounds until explicit stop; rollover does not require re-arm',async()=>{
 const {startContinuousSession,shouldScanRounds,stopContinuousSession}=await import('../src/btp-v2-core.mjs');
 const running=startContinuousSession(initialV2State(),{now:100});
 assert.equal(shouldScanRounds(running),true);
 running.lastProcessedRound='BTC-ROUND-1';
 assert.equal(shouldScanRounds(running),true);
 const stopped=stopContinuousSession(running,{now:200});
 assert.equal(shouldScanRounds(stopped),false);
});
test('continuous session scans but does not bypass safety gates for entries',async()=>{
 const {startContinuousSession,evaluateRoundEntry}=await import('../src/btp-v2-core.mjs');
 const state=startContinuousSession(initialV2State());
 const marketData={complete:true,at:Date.now()};
 const base={state,round:{ticker:'BTC-ROUND-2'},marketData,accountVerified:true,flat:true,risk:{allowed:true}};
 assert.equal(evaluateRoundEntry(base).enter,true);
 assert.equal(evaluateRoundEntry({...base,accountVerified:false}).reason,'KALSHI_ACCOUNT_NOT_VERIFIED');
 assert.equal(evaluateRoundEntry({...base,flat:false}).reason,'POSITION_NOT_FLAT');
 assert.equal(evaluateRoundEntry({...base,risk:{allowed:false,reason:'DAILY_LOSS_LIMIT'}}).reason,'DAILY_LOSS_LIMIT');
});

test('open position does not stop continuous round scanning or position management, but blocks stacking',async()=>{
 const {startContinuousSession,evaluateContinuousCycle}=await import('../src/btp-v2-core.mjs');
 const state=startContinuousSession(initialV2State());
 const result=evaluateContinuousCycle({state,round:{ticker:'BTC-ROUND-3'},marketData:{complete:true,at:Date.now()},accountVerified:true,openPositions:[{ticker:'BTC-ROUND-2',quantity:1}],risk:{allowed:true}});
 assert.equal(result.sessionRunning,true);assert.equal(result.scan,true);assert.equal(result.managePositions,true);assert.equal(result.enter,false);assert.equal(result.reason,'POSITION_OPEN_MONITOR_AND_PROTECT');
});
test('open position may continue across round rollover without re-arming session',async()=>{
 const {startContinuousSession,evaluateContinuousCycle}=await import('../src/btp-v2-core.mjs');
 const state=startContinuousSession(initialV2State());
 for(const ticker of ['BTC-ROUND-4','BTC-ROUND-5']){
  const result=evaluateContinuousCycle({state,round:{ticker},marketData:{complete:true,at:Date.now()},accountVerified:true,openPositions:[{ticker:'BTC-ROUND-3',quantity:1}],risk:{allowed:true}});
  assert.equal(result.scan,true);assert.equal(result.managePositions,true);assert.equal(result.enter,false);
 }
});
