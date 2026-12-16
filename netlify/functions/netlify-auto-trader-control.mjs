import {owner,json,errorResponse,fail} from './lib/access.mjs';
import {createNetlifyTrader} from './lib/netlify-auto-trader.mjs';
import {reconcile,reconcileManualExit,validateLimits,emergencyStop} from '../../src/live-execution.mjs';
import {accountRisk,confirmedTradeHistory} from '../../src/live-accounting.mjs';
import {parseLiveQuote} from './lib/live-runtime.mjs';

const CAPS={orderCents:500,dailyCents:500,lossCents:300,maxPositions:1};
function verifiedManualExitHistory(state){
 const intents=Array.isArray(state?.intents)?state.intents:[];
 return intents.filter(i=>i.manualExit===true&&i.status==='RECONCILED').slice(-25).reverse().map(exit=>{
  const entry=intents.find(i=>i.ticker===exit.ticker&&i.action==='buy'&&i.status==='RECONCILED');
  return {ticker:exit.ticker,side:exit.side,quantity:Number(exit.filled??exit.qty)||0,
   entryOrderId:entry?.orderId||null,exitOrderId:exit.orderId||null,at:exit.at||null,
   status:'MANUALLY_EXITED · VERIFIED FROM KALSHI SELL FILL'};
 });
}

function capped(limits){return {...limits,unlimitedBudgets:false,...Object.fromEntries(Object.entries(CAPS).map(([k,v])=>[k,Math.min(limits[k]??v,v)]))};}
export default async req=>{try{
 const user=await owner(),trader=await createNetlifyTrader(user.id),{repo,db}=trader;
 if(req.method==='GET'){
  const {state,lock}=await repo.read(),heartbeat=await db.get('heartbeat/'+user.id,{type:'json'}),schedulerHeartbeat=await db.get('scheduler-heartbeat',{type:'json'});
  let tradeView={status:'UNAVAILABLE',reason:'ACCOUNT_SNAPSHOT_NOT_CHECKED',positions:[],history:[]};
  try{
   const exchange=await trader.client(false),snapshot=await exchange.snapshot(),viewState=structuredClone(state);
   reconcile(viewState,snapshot);
   const risk=accountRisk(viewState,snapshot);
   const positions=[];
   for(const p of risk.open){
    let quote=null;
    try{const response=await exchange.request('GET','/trade-api/v2/markets/'+encodeURIComponent(p.ticker));
     quote=parseLiveQuote(response.market,p.ticker,Date.now(),Date.now());
    }catch{}
    const sideBid=quote&&Number.isFinite(quote[p.side+'Bid'])?quote[p.side+'Bid']:null;
    const entryFills=(snapshot.fills||[]).filter(f=>viewState.intents.some(i=>i.ticker===p.ticker&&i.action==='buy'&&i.orderId===f.order_id));
    const filledQty=entryFills.reduce((sum,f)=>sum+Number(f.count_fp??f.count??0),0);
    const grossEntry=entryFills.reduce((sum,f)=>{const yes=Number(f.yes_price_dollars);const px=p.side==='up'?yes*100:(1-yes)*100;return sum+px*Number(f.count_fp??f.count??0);},0);
    const entryPriceCents=filledQty>0&&Number.isFinite(grossEntry)?grossEntry/filledQty:p.entryCents;
    positions.push({ticker:p.ticker,side:p.side,qty:p.qty,entryCents:p.entryCents,entryPriceCents,
     entryPct:entryPriceCents, bidCents:sideBid,exitPct:sideBid,
     unrealizedPnlCents:sideBid===null?null:p.qty*sideBid-p.cost,
     quoteAt:quote?.at??null,source:'pro-scalper'});
   }
   const history=confirmedTradeHistory(viewState).map(t=>{
    const fills=(snapshot.fills||viewState.evidence?.fills||[]).filter(f=>(f.ticker||f.market_ticker)===t.ticker);
    const sells=fills.filter(f=>f.action==='sell');
    const soldQty=sells.reduce((sum,f)=>sum+Number(f.count_fp??f.count??0),0);
    const exitGross=sells.reduce((sum,f)=>{const yes=Number(f.yes_price_dollars);const px=t.side==='up'?yes*100:(1-yes)*100;return sum+px*Number(f.count_fp??f.count??0);},0);
    return {...t,exitPriceCents:soldQty>0?exitGross/soldQty:null};
   });
   const events=Object.values(state.scalperEvents||{}).filter(e=>Date.now()-e.at>=0&&Date.now()-e.at<=15000).sort((a,b)=>b.at-a.at);
   tradeView={status:'VERIFIED',checkedAt:Date.now(),positions,history:history.slice(0,5),
    proScalperAction:events[0]?.action||null,proScalperTicker:events[0]?.ticker||null,
    heartbeatStatus:heartbeat?.status||null};
  }catch(error){tradeView={status:'UNAVAILABLE',reason:/^[A-Z0-9_:.-]{2,80}$/.test(error.message||'')?error.message:'ACCOUNT_SNAPSHOT_UNAVAILABLE',positions:[],history:[]};}
  const readinessFailures=[];
  if(tradeView.status!=='VERIFIED')readinessFailures.push({code:tradeView.reason||'ACCOUNT_SNAPSHOT_UNAVAILABLE',message:'Authenticated Kalshi production account snapshot is unavailable. Check the saved production API key, Netlify encryption setting, and Kalshi API response; retry only after a fresh snapshot succeeds.'});
  if(lock)readinessFailures.push({code:'EXECUTION_BUSY',message:'A Netlify execution lock is active. Force Start will only recover it after the stale-lock and heartbeat checks pass.'});
  if(state.enabled===true&&state.manualArmVersion===1&&!await repo.stopped())readinessFailures.push({code:'ALREADY_ARMED',message:'The Netlify auto trader is already armed.'});
  const stopped=await repo.stopped();
  return json({platform:'NETLIFY',manualExitHistory:verifiedManualExitHistory(state),enabled:state.enabled===true&&state.manualArmVersion===1&&!stopped,
   stopped,busy:!!lock,limits:capped(state.limits||CAPS),risk:state.risk||null,
   lastReconciledAt:state.lastReconciledAt||null,heartbeat:heartbeat?{...heartbeat,result:heartbeat}:null,schedulerHeartbeat,engine:'NETLIFY_NATIVE_V1',
   canArm:tradeView.status==='VERIFIED'&&!lock,failures:readinessFailures,entryMode:state.entryMode||'balanced',manualStartAvailable:true,liveOrdersRequireAuthenticatedKalshi:true,tradeView});
 }
 if(req.method!=='POST')fail(405,'Method not allowed');
 if(req.headers.get('origin')!==new URL(req.url).origin)fail(403,'Origin mismatch');
 if(!req.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail(415,'JSON required');
 const body=await req.json();
 if(body.action==='scalper-event')return json(await trader.accept(body.signal));
 if(body.action==='tick')return json(await trader.tick());
 const action=body.action==='force-start'?'start':body.action;
 if(!['start','stop','emergency-stop','configure','reconcile'].includes(action))fail(400,'Invalid action');
 if(action==='start'&&!['START_REAL_MONEY_WITH_LIMITS','FORCE_START_REAL_MONEY_WITH_LIMITS'].includes(body.confirmation))
  return json({enabled:false,error:'EXPLICIT_LIVE_CONFIRMATION_REQUIRED'},409);
 if(action==='stop'||action==='emergency-stop')await repo.stop();
 if(action==='start'){
  const before=await repo.read(),lock=before.lock;
  const now=Date.now(),lockAgeMs=lock&&Number.isFinite(lock.at)?Math.max(0,now-lock.at):null;
  const ownerHeartbeat=await db.get('heartbeat/'+user.id,{type:'json'});
  const schedulerStatus=await db.get('scheduler-heartbeat',{type:'json'});
  const ownerHeartbeatAgeMs=Number.isFinite(ownerHeartbeat?.at)?Math.max(0,now-ownerHeartbeat.at):null;
  const schedulerHeartbeatAgeMs=Number.isFinite(schedulerStatus?.at)?Math.max(0,now-schedulerStatus.at):null;
  const stale=lockAgeMs!==null&&lockAgeMs>=300000;
  if(lock&&!stale)return json({enabled:false,error:'EXECUTION_BUSY',reason:'LOCK_NOT_STALE',
   detail:'A Netlify execution still owns the trading lock. The lock is '+Math.ceil(lockAgeMs/1000)+' seconds old; owner heartbeat age: '+(ownerHeartbeatAgeMs===null?'unknown':Math.ceil(ownerHeartbeatAgeMs/1000)+'s')+'; scheduler heartbeat age: '+(schedulerHeartbeatAgeMs===null?'unknown':Math.ceil(schedulerHeartbeatAgeMs/1000)+'s')+'. Stop new entries and retry after the active invocation finishes. The lock was not cleared.',
   lockAgeMs,ownerHeartbeatAgeMs,schedulerHeartbeatAgeMs},409);
  if(stale){
   // Force Start is an explicit re-arm: set the stop fence first, then require
   // stale heartbeat and complete exchange reconciliation before releasing a lease.
   await repo.stop();
   let exchangeSnapshot=null;
   const unresolved=(before.state.intents||[]).some(i=>!['RECONCILED','ABORTED'].includes(i.status));
   if(before.state.enabled===true||(!before.state.protectionOnly&&unresolved)){
    try{const exchange=await trader.client(false);exchangeSnapshot=await exchange.snapshot();}
    catch(error){return json({enabled:false,error:'STALE_LOCK_EXCHANGE_VERIFICATION_FAILED',reason:/^[A-Z0-9_:.-]+$/.test(error.message||'')?`${error.message}${error.snapshotPhase?'_AT_'+error.snapshotPhase:''}`:'KALSHI_SNAPSHOT_UNAVAILABLE'},409);}
   }
   const recovery=await repo.recoverStaleLock({maxAgeMs:300000,exchangeSnapshot});
   if(!recovery.recovered&&!['NO_LOCK','LOCK_NOT_STALE'].includes(recovery.reason))
    return json({enabled:false,error:recovery.reason,reason:recovery.reason,
     detail:recovery.reason==='WORKER_HEARTBEAT_STILL_FRESH'
      ?'The Netlify worker heartbeat is still recent. The lock cannot be taken over safely yet. Wait for the invocation to finish, then retry; do not clear the lock manually.'
      :recovery.reason==='STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED'
      ?'Kalshi account orders, fills, positions or settlements do not reconcile with the saved trade ledger. Preserve all records and resolve the exact mismatch before re-arming.'
      :recovery.reason==='STALE_LOCK_EXCHANGE_VERIFICATION_REQUIRED'
      ?'A fresh complete Kalshi production snapshot is required before this abandoned lock can be released.'
      :'Stale-lock recovery was refused by the safety checks. The lock and trade records were preserved.',
     lockAgeMs,ownerHeartbeatAgeMs,schedulerHeartbeatAgeMs},409);
  }
 }
 const startFence=action==='start'?await repo.fence():null;
 const session=await repo.acquire();
 try{
  const state=session.state;
  if(action==='configure'){
   if(state.enabled||!await repo.stopped())fail(409,'Stop before changing limits');
   const requested=body.limits||{};const requestedOrderCents=Number.isSafeInteger(requested.orderCents)?requested.orderCents:(state.limits.requestedOrderCents??state.limits.orderCents);
   if(!Number.isSafeInteger(requestedOrderCents)||requestedOrderCents<100||requestedOrderCents>10000)fail(400,'Trade amount must be between $1.00 and $100.00');
   const limits=capped({...state.limits,...requested,orderCents:Math.min(requestedOrderCents,CAPS.orderCents)});
   limits.requestedOrderCents=requestedOrderCents;
   validateLimits(limits);state.limits=limits;
   if(body.entryMode!==undefined){if(!['easy','balanced','extreme'].includes(body.entryMode))fail(400,'Invalid entry mode');state.entryMode=body.entryMode;}
   await session.persist(state);return json({ok:true,limits:state.limits,entryMode:state.entryMode||'balanced'});
  }
  if(action==='reconcile'){
   const exchange=await trader.client(false),snapshot=await exchange.snapshot();
   reconcile(state,snapshot);state.risk=accountRisk(state,snapshot);state.lastReconciledAt=Date.now();
   await session.persist(state);return json({reconciled:true,risk:state.risk,checkedAt:state.lastReconciledAt});
  }
  if(action==='start'){
   // Require a fresh, complete authenticated production snapshot before arming.
   const exchange=await trader.client(false),snapshot=await exchange.snapshot();
   try{reconcile(state,snapshot);}catch(error){
    const mismatch=error.settlementMismatch||error.positionMismatch;
    const repaired=mismatch&&await repo.stopped()&&reconcileManualExit(state,snapshot,mismatch);
    if(!repaired)throw error;
   }
   state.risk=accountRisk(state,snapshot);
   state.lastReconciledAt=Date.now();
   const limits=capped(state.limits||CAPS);validateLimits(limits);state.limits=limits;
   await repo.startFence(startFence);
   state.manualArmVersion=1;state.scalperArmedAt=Date.now();state.scalperEvents={};state.crossCoinArmed=true;
   state.enabled=true;state.stopped=false;state.failure=null;
   await session.persist(state);
   await db.setJSON('runner-owner',{userId:user.id,configuredAt:Date.now(),platform:'NETLIFY'});
   await trader.heartbeat({status:'ARMED_WAITING',reason:'WAITING_FOR_FRESH_PRO_SCALPER_SIGNAL'});
   return json({ok:true,enabled:true,status:'ARMED_WAITING',platform:'NETLIFY',limits:state.limits,risk:state.risk});
  }
  state.enabled=false;state.stopped=true;state.scalperEvents={};await session.persist(state);
  if(!state.intents?.length)return json({ok:true,stopped:true,cancelled:true,positionsClosed:false});
  const exchange=await trader.client(true);
  const result=await emergencyStop({state,client:exchange,persist:session.persist});
  await trader.heartbeat({status:'STOPPED',cancelled:result.cancelled===true});
  return json({ok:true,...result});
 }finally{await session.release();}
}catch(e){
 if(e.positionMismatch){const {ticker,botQuantity,exchangeQuantity}=e.positionMismatch;return json({enabled:false,error:`POSITION_MISMATCH_${ticker}`,detail:`KaiBot records ${botQuantity} contracts; Kalshi reports ${exchangeQuantity}. Reconciliation is required before Force Start.`},409);}
 if(e.settlementMismatch)return json({enabled:false,error:'SETTLEMENT_MISMATCH',detail:'Kalshi settlement evidence does not match the recorded position. Force Start remains blocked.'},409);
 if(/^[A-Z][A-Z0-9_:.-]+$/.test(e.message||''))return json({enabled:false,error:e.message},503);
 return errorResponse(e)}};
