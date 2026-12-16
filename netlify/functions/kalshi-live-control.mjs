import {owner,json,errorResponse,fail} from './lib/access.mjs';
import {runtime} from './lib/live-runtime.mjs';
import {liveBuildCommit,releaseStatus} from './lib/kalshi-release-gate.mjs';
import {ENTRY_MODES,validateLimits,reconcile,reconcileManualExit,emergencyStop} from '../../src/live-execution.mjs';
import {accountRisk,confirmedTradeHistory} from '../../src/live-accounting.mjs';
import {deriveManualPositions,verifyManualProtectionPending} from '../../src/manual-position-protection.mjs';
import {parseLiveQuote} from './lib/live-runtime.mjs';
const liveTrialCaps={orderCents:100,dailyCents:500,lossCents:300,maxPositions:1};
function verifiedManualExitHistory(state){
 const intents=Array.isArray(state?.intents)?state.intents:[];
 return intents.filter(i=>i.manualExit===true&&i.status==='RECONCILED').slice(-25).reverse().map(exit=>{
  const entry=intents.find(i=>i.ticker===exit.ticker&&i.action==='buy'&&i.status==='RECONCILED');
  return {ticker:exit.ticker,side:exit.side,quantity:Number(exit.filled??exit.qty)||0,
   entryOrderId:entry?.orderId||null,exitOrderId:exit.orderId||null,at:exit.at||null,
   status:'MANUALLY_EXITED · VERIFIED FROM KALSHI SELL FILL'};
 });
}

function effectiveLiveLimits(limits){
 if(limits.unlimitedBudgets===true)return limits;
 return {...limits,...Object.fromEntries(Object.entries(liveTrialCaps).map(([key,cap])=>[key,Math.min(limits[key],cap)]))};
}
function exceedsLiveCaps(limits){
 if(limits.unlimitedBudgets===true)return limits.orderCents>20000||limits.maxPositions!==1;
 return Object.entries(liveTrialCaps).some(([key,cap])=>limits[key]>cap);
}
export function createLiveControl({getOwner=owner,getRuntime=runtime,getRelease=releaseStatus,getCommit=liveBuildCommit}={}){return async req=>{try{
 const user=await getOwner(),live=await getRuntime(user.id);
 if(req.method==='GET'){
  const {state,lock}=await live.repo.read();let trades=null;try{trades=confirmedTradeHistory(state);}catch{}
  const protectionOnly=state.protectionOnly===true;
  const enabled=state.manualArmVersion===1&&state.enabled&&(protectionOnly||!!state.scalperArmedAt)&&!await live.repo.stopped();
  const stopped=await live.repo.stopped();
  const lockAgeMs=lock&&Number.isFinite(lock.at)?Math.max(0,Date.now()-lock.at):null;
  const heartbeat=await live.db.get('heartbeat/'+user.id,{type:'json'});
  const heartbeatStale=!Number.isFinite(heartbeat?.at)||Date.now()-heartbeat.at>=300000;
  const unresolvedIntents=(state.intents||[]).filter(i=>!['RECONCILED','ABORTED'].includes(i.status));
  const safeBase=!!lock&&lockAgeMs>=300000&&stopped&&!state.enabled&&!state.manualProtectionPending&&heartbeatStale;
  const lockRecoveryBlocker=!lock?null:lockAgeMs<300000?'LOCK_NOT_OLD_ENOUGH':state.manualProtectionPending?'MANUAL_EXIT_PENDING':!stopped?'LIVE_STOP_FENCE_NOT_SET':!heartbeatStale?'WORKER_HEARTBEAT_STILL_FRESH':(state.enabled||(!state.protectionOnly&&unresolvedIntents.length))?'EXCHANGE_RECONCILIATION_REQUIRED':null;
  const response={...getRelease(),trades,enabled,protectionOnly,canArm:true,manualExitHistory:verifiedManualExitHistory(state),
   officialScalperExecution:await live.db.get('official-scalper-execution/'+user.id,{type:'json'}),
   stopped,busy:!!lock,lockAgeMs,busyReason:lock?'EXECUTION_WORKER_BUSY':null,lockRecoveryBlocker,
   staleLockRecoveryEligible:safeBase&&!state.protectionOnly&&unresolvedIntents.length===0,
   protectionLockRecoveryEligible:safeBase,
   entryMode:state.entryMode??'balanced',limits:effectiveLiveLimits(state.limits),
   risk:state.risk||null,failure:state.failure||null,lastReconciledAt:state.lastReconciledAt||null,
   manualProtectionPending:state.manualProtectionPending||null,
   manualProtectionHistory:(state.manualProtectionHistory||[]).slice(-100).reverse(),
   heartbeat:await live.db.get('heartbeat/'+user.id,{type:'json'})};
  if(new URL(req.url).searchParams.get('includePositions')==='1'){
   const cacheKey='manual-position-snapshot/'+user.id,now=Date.now();
   let cached=null;
   try{cached=await live.db.get(cacheKey,{type:'json'});}catch{}
   // Reuse a recent verified exchange snapshot instead of multiplying REST
   // reads on every dashboard repaint. Keep the last good position data if
   // Kalshi rate-limits a refresh; never relabel stale quotes as live.
   if(cached&&Array.isArray(cached.positions)&&now-Number(cached.checkedAt)<20000){
    response.manualPositions=cached.positions;
    response.manualPositionsCheckedAt=cached.checkedAt;
    response.manualPositionsCached=true;
   }else{
    try{
     const exchange=await live.client(false),snapshot=await (exchange.positionSnapshot?
      exchange.positionSnapshot({includeTickers:state.manualProtectionPending?[state.manualProtectionPending.ticker]:[]}):exchange.snapshot());
     if(state.manualProtectionPending){
      response.manualExitReconciliation=verifyManualProtectionPending(state.manualProtectionPending,snapshot);
      response.manualExitReconciliation.ticker=state.manualProtectionPending.ticker;
     }
     const positions=deriveManualPositions(snapshot);
     const valued=await Promise.all(positions.map(async p=>{
      const at=Date.now(),data=await exchange.request('GET','/trade-api/v2/markets/'+encodeURIComponent(p.ticker));
      const quote=parseLiveQuote(data.market,p.ticker,at,Date.now()),bid=quote?.[p.side+'Bid']??null;
      return {...p,bidCents:bid,peakCents:Number.isFinite(state.manualProtectionPeaks?.[p.ticker])?state.manualProtectionPeaks[p.ticker]:p.entryCents,estimatedPnlCents:Number.isFinite(bid)?(bid-p.entryCents)*p.qty:null,quoteAt:quote?.at??null};
     }));
     response.manualPositions=valued;
     response.manualPositionsCheckedAt=Date.now();
     try{await live.db.setJSON(cacheKey,{positions:valued,checkedAt:response.manualPositionsCheckedAt});}catch{}
    }catch(error){
     if(cached&&Array.isArray(cached.positions)){
      response.manualPositions=cached.positions;
      response.manualPositionsCheckedAt=cached.checkedAt;
      response.manualPositionsStale=true;
      response.manualPositionsWarning=error.message==='KALSHI_HTTP_429'?'POSITION_REFRESH_DELAYED':'POSITION_DATA_REFRESH_DELAYED';
     }else{
      response.manualPositionsError=/^[A-Z0-9_:.-]+$/.test(error.message||'')?error.message:'MANUAL_POSITION_READ_FAILED';
     }
    }
   }
  }
  return json(response);
 }
 if(req.method!=='POST')fail(405,'Method not allowed');
 if(req.headers.get('origin')!==new URL(req.url).origin)fail(403,'Origin mismatch');
 if(!req.headers.get('content-type')?.startsWith('application/json'))fail(415,'JSON required');
 const body=await req.json(),action=body?.action;
 if(!['start','stop','emergency-stop','protect-start','protect-stop','configure','reconcile','tick','scalper-event'].includes(action))fail(400,'Invalid action');
 if(action==='start'&&body.confirmation!=='START_REAL_MONEY_WITH_LIMITS')return json({enabled:false,error:'EXPLICIT_LIVE_CONFIRMATION_REQUIRED'},409);
 if(action==='protect-start'&&body.confirmation!=='START_POSITION_PROTECTION')return json({enabled:false,error:'EXPLICIT_PROTECTION_CONFIRMATION_REQUIRED'},409);
 if(action==='scalper-event'){
  // owner() above already verifies the authenticated account's owner role.
  // Do not require a second, unrelated KALSHI_LIVE_OWNER_ID environment
  // setting: the browser forwards signals from that same owner session.
  return json(await live.acceptScalperEvent(body.signal));
 }
 if(action==='tick')return json(await live.tick());
 if(action==='stop'||action==='emergency-stop'||action==='protect-stop')await live.repo.stop();
 // Recover only a provably idle stale lease. Full live mode additionally
 // requires all prior bot intents reconciled; exit-only protection may recover
 // around unrelated historical intents, but never an active worker, pending
 // manual exit, fresh heartbeat, enabled state, or live stop-fence.
 if(action==='start'||action==='protect-start'||action==='stop'||action==='emergency-stop'||action==='protect-stop'){
  let manualExitVerification=null;
  const current=(await live.repo.read()).state;
  if(current.manualProtectionPending){
   try{
    const readClient=await live.client(false);
    const snapshot=await (readClient.positionSnapshot?readClient.positionSnapshot({includeTickers:[current.manualProtectionPending.ticker]}):readClient.snapshot());
    manualExitVerification=verifyManualProtectionPending(current.manualProtectionPending,snapshot);
    if(manualExitVerification.status!=='EXIT_ORDER_RECONCILED')
     return json({enabled:false,error:'MANUAL_EXIT_PENDING',reason:manualExitVerification.status},409);
   }catch(error){
    return json({enabled:false,error:'MANUAL_EXIT_PENDING',reason:/^[A-Z0-9_:.-]+$/.test(error.message||'')?error.message:'KALSHI_EXIT_RECONCILIATION_UNAVAILABLE'},409);
   }
  }
  const beforeRecovery=await live.repo.read();
  let exchangeSnapshot=null;
  const staleLock=beforeRecovery.lock&&Number.isFinite(beforeRecovery.lock.at)&&Date.now()-beforeRecovery.lock.at>=300000;
  const unresolvedBefore=(beforeRecovery.state.intents||[]).some(i=>!['RECONCILED','ABORTED'].includes(i.status));
  if(staleLock&&(beforeRecovery.state.enabled===true||(!beforeRecovery.state.protectionOnly&&unresolvedBefore))){
   try{
    const readClient=await live.client(false);
    exchangeSnapshot=await readClient.snapshot();
   }catch(error){
    return json({enabled:false,error:'STALE_LOCK_EXCHANGE_VERIFICATION_FAILED',reason:/^[A-Z0-9_:.-]+$/.test(error.message||'')?error.message:'KALSHI_SNAPSHOT_UNAVAILABLE'},409);
   }
  }
  const recovery=await live.repo.recoverStaleLock({maxAgeMs:300000,protectionOnly:action==='protect-start',manualExitVerification,exchangeSnapshot});
  if(!recovery.recovered&&!['NO_LOCK','LOCK_NOT_STALE'].includes(recovery.reason))
   return json({enabled:false,error:recovery.reason,reason:recovery.reason,stopRequested:action==='stop'||action==='emergency-stop'||action==='protect-stop',cancelled:false},409);
 }
 const startFence=action==='start'||action==='protect-start'?await live.repo.fence():null;
 const attempts=action==='start'||action==='protect-start'||action==='reconcile'?61:1;
 let session;
 for(let attempt=1;attempt<=attempts;attempt++){
  try{session=await live.repo.acquire();break;}catch(e){
   if(e.message!=='EXECUTION_BUSY')throw e;
   if(attempt<attempts){await new Promise(resolve=>setTimeout(resolve,250));continue;}
  if(action==='stop'||action==='emergency-stop'||action==='protect-stop')return json({enabled:false,stopRequested:true,cancelled:false,error:'Worker busy; cancellation pending, not verified'},202);
  return json({error:'Worker busy. This action was not completed. Try again when the worker is idle.'},409);
  }
 }
 try{
  const state=session.state;
  if(action==='configure'){
   if(state.enabled||!await live.repo.stopped())fail(409,'Stop before changing limits');
   try{validateLimits(body.limits);}catch(e){fail(400,e.message)}
   if(exceedsLiveCaps(body.limits))fail(400,'Live limits exceed the approved trial caps');
   if(body.entryMode!==undefined&&!Object.hasOwn(ENTRY_MODES,body.entryMode))fail(400,'Invalid live entry mode');
   state.entryMode=body.entryMode??state.entryMode??'balanced';
   state.limits=body.limits.unlimitedBudgets===true?
    {...body.limits,dailyCents:state.limits.dailyCents,lossCents:state.limits.lossCents}:body.limits;
   await session.persist(state);return json({ok:true,limits:state.limits,...getRelease()});
  }
  if(action==='stop'||action==='emergency-stop'||action==='protect-stop'){
   state.enabled=false;state.stopped=true;state.protectionOnly=false;await session.persist(state);
   if(!state.intents.length)return json({stopped:true,cancelled:true,positionsClosed:false,scope:'No bot orders have been submitted; manual Kalshi orders are untouched'});
   const client=await live.client();try{reconcile(state,await client.snapshot());await session.persist(state);}catch{}
   return json(await emergencyStop({state,client,persist:session.persist}));
  }
  // Position-only protection is authorized by the owner() authentication above;
  // it must not depend on the separate scheduled live-scalper owner setting.
  // A stale bot-settlement warning must not block the independent manual
  // position-only protector. Only an explicit reconcile action runs bot accounting.
  if(action==='reconcile'){
   const client=await live.client();
   const snapshot=await client.snapshot();
   const commit=getCommit();
   if(action==='reconcile'&&commit&&snapshot.complete){
    await live.db.setJSON('release-receipts/'+user.id+'/'+commit+'/authentication',{
     commit,at:Date.now(),test:'production-authenticated-account-snapshot',verified:true
    });
   }
   try{reconcile(state,snapshot);}catch(e){
    const mismatchDetails=e.settlementMismatch||e.positionMismatch;
    const repaired=mismatchDetails&&await live.repo.stopped()&&reconcileManualExit(state,snapshot,mismatchDetails);
    if(!repaired){
     if(e.settlementMismatch){
      const {ticker,botQuantity,exchangeQuantity,invalidResult,invalidTime}=e.settlementMismatch;
      const reason=invalidResult||invalidTime?'Kalshi settlement result or timestamp could not be verified.':
       'KaiBot signed quantity '+botQuantity+' differs from Kalshi settlement quantity '+exchangeQuantity+'.';
      return json({error:'Settlement mismatch for '+ticker+'. '+reason},409);
     }
     const mismatch=/^POSITION_MISMATCH_(.+)$/.exec(e.message);
     if(action!=='reconcile'||!mismatch||state.intents.some(intent=>intent.ticker===mismatch[1]&&intent.status!=='ABORTED'))throw e;
     const positions=snapshot.positions.filter(p=>Number(p.position_fp??p.position)!==0&&
      !state.intents.some(intent=>intent.ticker===p.ticker&&intent.status!=='ABORTED'))
      .map(p=>({ticker:p.ticker,quantity:p.position_fp??p.position}));
     return json({...getRelease(),accountReadVerified:true,reconciled:false,positions,
      error:'Kalshi account read passed. Open positions outside this bot block reconciliation: '+positions.map(p=>p.ticker+' ('+p.quantity+' contracts)').join(', ')+'.'},409);
    }
   }
   state.risk=accountRisk(state,snapshot);state.failure=null;state.lastReconciledAt=Date.now();
   // Manual protection may be armed before a position exists. It watches the authenticated Kalshi account and only acts after a verified position, fills and executable bid are available.
   await session.persist(state);
  }
  if(action==='start'||action==='protect-start'){
   // Validate and persist runner ownership before touching the enabled state.
   validateLimits(state.limits);
   const nextLimits=effectiveLiveLimits(state.limits);
   // Register this already-authenticated owner for the scheduled worker.
   // The runner revalidates the owner's role before every tick; no separate
   // deployment environment-variable handoff is required to start this account.
   await live.db.setJSON('runner-owner',{userId:user.id,configuredAt:Date.now(),source:action==='start'?'owner-authenticated-live-arm':'owner-authenticated-protection-arm'});
   // Flip the stop fence before persisting enabled=true. A concurrent STOP
   // rejects the arm while the stored state is still disabled.
   await live.repo.startFence(startFence);
   state.limits=nextLimits;
   state.scalperArmedAt=Date.now();
   state.scalperEvents={};
   state.crossCoinArmed=action==='start';
   state.manualArmVersion=1;
   state.protectionOnly=action==='protect-start';
   state.protectionStartedAt=action==='protect-start'?Date.now():null;
   if(action==='protect-start'){
    state.manualProtectionPositionsAt=Date.now();
    state.manualProtectionOpenCount=0;
    // Best-effort read-only count for the confirmation response. Failure does
    // not block pre-arm; the scheduled monitor independently requires a fresh,
    // complete account snapshot before it can inspect or sell anything.
    try{
     const readClient=await live.client(false);
     const snap=await (readClient.positionSnapshot?readClient.positionSnapshot():readClient.snapshot());
     if(snap?.complete&&Array.isArray(snap.positions)&&Array.isArray(snap.fills))
      state.manualProtectionOpenCount=deriveManualPositions(snap).length;
    }catch{}
   }else{
    state.failure=null;
   }
   state.enabled=true;
   state.stopped=false;
   await session.persist(state);
   return json({ok:true,enabled:true,protectionOnly:state.protectionOnly,
    openPositions:action==='protect-start'?(state.manualProtectionOpenCount||0):(state.risk?.open?.length||0),
    stopped:false,status:state.protectionOnly?'PROTECTION_ARMED_WAITING':'ARMED_WAITING',
    reason:'AWAITING_EXECUTION_CHECKS',armedAt:state.protectionStartedAt||state.scalperArmedAt});
  }
  return json({reconciled:true,risk:state.risk,checkedAt:state.lastReconciledAt,...getRelease()});
 }finally{await session.release();}
}catch(e){
 if(e.positionMismatch){
  const {ticker,botQuantity,exchangeQuantity}=e.positionMismatch;
  return json({enabled:false,error:`Position mismatch for ${ticker}. KaiBot recorded ${botQuantity} contracts. Kalshi reports ${exchangeQuantity} contracts.`},409);
 }
 if(e.settlementRevenueMismatch){
  const {ticker,revenue,expectedRevenue,yes,no,result}=e.settlementRevenueMismatch;
  return json({enabled:false,error:`Settlement revenue mismatch for ${ticker}. Kalshi reported ${revenue} cents. Expected ${expectedRevenue} cents for ${yes} YES and ${no} NO with result ${result}.`},409);
 }
 if(e.status)return errorResponse(e);
 if(/^[A-Z][A-Z0-9_:.-]+$/.test(e.message||''))return json({enabled:false,error:e.message},503);return errorResponse(e)}};}
export default createLiveControl();
