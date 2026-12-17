import {randomUUID} from 'node:crypto';
import {initialState,reconcile} from '../../../src/live-execution.mjs';
export function liveRepository(db,userId,{recoverDemoLock}={}){
 if(!/^[a-zA-Z0-9_-]{8,128}$/.test(userId))throw Error('INVALID_OWNER_ID');
 const key='owner/'+userId;
 const read=()=>db.getWithMetadata(key,{type:'json'});
 async function acquire(){
  const current=await read();
  if(current?.data?.lock){
   if(userId!=='demo-lifecycle-v1'||!recoverDemoLock)throw Error('EXECUTION_BUSY');
   const recovered=await recoverDemoLock(current.data);
   if(!recovered)throw Error('EXECUTION_BUSY');
   const result=await db.setJSON(key,{state:recovered,lock:null},{onlyIfMatch:current.etag});
   // Defer all order handling to the next scheduled invocation.
   if(!result.modified)throw Error('EXECUTION_BUSY');
   throw Error('DEMO_LOCK_RECOVERED');
  }
  const token=randomUUID(),record={state:current?.data?.state||initialState(),lock:{token,at:Date.now()}};
  const result=await db.setJSON(key,record,current?{onlyIfMatch:current.etag}:{onlyIfNew:true});
  if(!result.modified||!result.etag)throw Error('EXECUTION_BUSY');let etag=result.etag;
  return {state:record.state,async persist(state){record.state=state;const r=await db.setJSON(key,record,{onlyIfMatch:etag});if(!r.modified||!r.etag)throw Error('STATE_CONFLICT');etag=r.etag;},
   async release(){const r=await db.setJSON(key,{state:record.state,lock:null},{onlyIfMatch:etag});if(!r.modified)throw Error('LOCK_RELEASE_CONFLICT');}};
 }
 const stopKey=key+'/stop';
 return {acquire,async read(){return (await read())?.data||{state:initialState(),lock:null};},
  async stop(){await db.setJSON(stopKey,{stopped:true,token:randomUUID(),at:Date.now()});},
  async stopped(){return (await db.get(stopKey,{type:'json'}))?.stopped!==false;},
  async startFence(expected){const current=await db.getWithMetadata(stopKey,{type:'json'});if((current?.etag||null)!==expected)throw Error('STOP_CHANGED_DURING_START');const r=await db.setJSON(stopKey,{stopped:false,token:randomUUID(),at:Date.now()},current?{onlyIfMatch:current.etag}:{onlyIfNew:true});if(!r.modified)throw Error('STOP_CHANGED_DURING_START');},
  async fence(){return (await db.getWithMetadata(stopKey,{type:'json'}))?.etag||null;},
  async recoverStaleLock({maxAgeMs=300000,now=Date.now(),protectionOnly=false,manualExitVerification=null,exchangeSnapshot=null,allowVerifiedFlatReset=false}={}){
   const current=await read(),lock=current?.data?.lock;
   let state=structuredClone(current?.data?.state||initialState());
   if(!lock)return {recovered:false,reason:'NO_LOCK'};
   if(!Number.isFinite(lock.at)||now-lock.at<maxAgeMs)return {recovered:false,reason:'LOCK_NOT_STALE'};
   if(state.manualProtectionPending){
    const pending=state.manualProtectionPending,verified=manualExitVerification;
    const matches=verified?.status==='EXIT_ORDER_RECONCILED'&&verified.ticker===pending.ticker&&
     (verified.orderId===pending.orderId||verified.clientOrderId===pending.clientOrderId)&&
     Number.isFinite(verified.filled)&&Number.isFinite(verified.remaining)&&
     Math.abs(verified.filled+verified.remaining-pending.qty)<=1e-7;
    if(!matches)return {recovered:false,reason:'MANUAL_EXIT_PENDING'};
    state.manualProtectionHistory??=[];
    state.manualProtectionHistory.push({...pending,...verified,verifiedAt:now});
    state.manualProtectionHistory=state.manualProtectionHistory.slice(-100);
    state.manualProtectionPending=null;
   }
   if(state.protectionOnly===true&&!protectionOnly)
    return {recovered:false,reason:'EXECUTION_STATE_NOT_SAFE_TO_RECOVER'};
   if(!await this.stopped())return {recovered:false,reason:'LIVE_FENCE_NOT_STOPPED'};
   const heartbeat=await db.get('heartbeat/'+userId,{type:'json'});
   if(Number.isFinite(heartbeat?.at)&&now-heartbeat.at<maxAgeMs)
    return {recovered:false,reason:'WORKER_HEARTBEAT_STILL_FRESH'};
   const unresolved=(state.intents||[]).some(i=>!['RECONCILED','ABORTED'].includes(i.status));
   // A stopped owner may explicitly request a flat-account recovery. This path
   // bypasses historical settlement accounting only when a fresh complete
   // exchange snapshot proves there are no positions and no resting orders.
   if(allowVerifiedFlatReset&&exchangeSnapshot?.complete&&Number.isFinite(exchangeSnapshot.at)&&
      now-exchangeSnapshot.at>=0&&now-exchangeSnapshot.at<=10000&&
      Array.isArray(exchangeSnapshot.positions)&&Array.isArray(exchangeSnapshot.orders)){
    const open=(exchangeSnapshot.positions||[]).filter(p=>Math.abs(Number(p.position_fp??p.position))>1e-7);
    const resting=(exchangeSnapshot.orders||[]).filter(o=>o.status==='resting');
    if(open.length||resting.length)return {recovered:false,reason:open.length?'KALSHI_OPEN_POSITIONS':'KALSHI_RESTING_ORDERS'};
    const prior=Array.isArray(state.intents)?state.intents:[];
    state.archivedIntents=[...(state.archivedIntents||[]),...prior];
    state.evidence=structuredClone({orders:exchangeSnapshot.orders||[],fills:exchangeSnapshot.fills||[],settlements:exchangeSnapshot.settlements||[]});
    state.intents=[];state.risk={day:new Date(now).toISOString().slice(0,10),
     dailyLossCents:state.risk?.dailyLossCents??0,openCostCents:0,open:[]};
    state.enabled=false;state.stopped=true;state.scalperEvents={};state.lastReconciledAt=now;state.riskArchiveCutoffAt=exchangeSnapshot.at;
    const reset=await db.setJSON(key,{state,lock:null},{onlyIfMatch:current.etag});
    return reset.modified?{recovered:true,reason:'VERIFIED_FLAT_LOCK_RECOVERED'}:{recovered:false,reason:'STATE_CHANGED_DURING_RECOVERY'};
   }
   // A crashed worker may leave enabled=true forever. Recover only after a fresh,
   // complete exchange snapshot proves every bot order/fill/position is reconciled.
   if(state.enabled===true||(!protectionOnly&&unresolved)){
    if(!exchangeSnapshot?.complete||!Number.isFinite(exchangeSnapshot.at)||now-exchangeSnapshot.at<0||now-exchangeSnapshot.at>10000)
     return {recovered:false,reason:'STALE_LOCK_EXCHANGE_VERIFICATION_REQUIRED'};
    try{reconcile(state,structuredClone(exchangeSnapshot),now);}catch{
     return {recovered:false,reason:'STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED'};
    }
    if((state.intents||[]).some(i=>!['RECONCILED','ABORTED'].includes(i.status)))
     return {recovered:false,reason:'STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED'};
   }
   // Clear the abandoned arm only after the stop fence, stale heartbeat, and
   // exchange ledger all agree. Never erase positions or order history.
   state.enabled=false;state.stopped=true;
   const result=await db.setJSON(key,{state,lock:null},{onlyIfMatch:current.etag});
   return result.modified?{recovered:true,reason:'STALE_IDLE_LOCK_RECOVERED'}:{recovered:false,reason:'STATE_CHANGED_DURING_RECOVERY'};
  }};
}
// Locks deliberately have no timed takeover: a crashed worker requires review,
// preventing a delayed worker from submitting after a replacement has acquired its budget.
