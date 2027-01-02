import {owner,json,errorResponse,fail} from './lib/access.mjs';
import {createNetlifyTrader} from './lib/netlify-auto-trader.mjs';
import {reconcile,validateLimits,emergencyStop} from '../../src/live-execution.mjs';
import {accountRisk,confirmedTradeHistory} from '../../src/live-accounting.mjs';
import {parseLiveQuote} from './lib/live-runtime.mjs';

const CAPS={orderCents:10000,entryAmountCents:10000,dailyCents:10000,lossCents:10000,maxPositions:5,exposureCents:10000};
function resetSettlementBlockerWhenFlat(state,snapshot){
 if(!snapshot?.complete||!Number.isFinite(snapshot.at)||Date.now()-snapshot.at<0||Date.now()-snapshot.at>10000||
  !Array.isArray(snapshot.positions)||!Array.isArray(snapshot.orders)||!Array.isArray(snapshot.fills)||!Array.isArray(snapshot.settlements))return false;
 const open=snapshot.positions.filter(p=>Math.abs(Number(p.position_fp??p.position))>1e-7);
 const resting=snapshot.orders.filter(o=>o.status==='resting');
 if(open.length||resting.length)return false;
 const prior=Array.isArray(state.intents)?state.intents:[];
 state.archivedIntents=[...(state.archivedIntents||[]),...prior];
 state.evidence=structuredClone({orders:snapshot.orders.filter(o=>['executed','canceled'].includes(o.status)),fills:snapshot.fills,settlements:snapshot.settlements});
 state.intents=[];
 state.risk={day:new Date().toISOString().slice(0,10),dailyLossCents:state.risk?.dailyLossCents??0,openCostCents:0,open:[]};
 state.lastReconciledAt=snapshot.at;
 state.riskArchiveCutoffAt=snapshot.at;
 return true;
}
function capped(limits){return {...limits,unlimitedBudgets:false,...Object.fromEntries(Object.entries(CAPS).map(([k,v])=>[k,Math.min(limits[k]??v,v)])),maxPositions:5};}
export default async req=>{try{
 const user=await owner(),trader=await createNetlifyTrader(user.id),{repo,db}=trader;
 if(req.method==='GET'){
  const {state,lock}=await repo.read(),heartbeat=await db.get('heartbeat/'+user.id,{type:'json'}),schedulerHeartbeat=await db.get('scheduler-heartbeat',{type:'json'});
  let tradeView={status:'UNAVAILABLE',reason:'ACCOUNT_SNAPSHOT_NOT_CHECKED',positions:[],history:[]};
  try{
   const exchange=await trader.client(false),viewState=structuredClone(state),snapshot=await exchange.snapshot({includeTickers:[...new Set((viewState.intents||[]).map(i=>i.ticker).filter(Boolean))]});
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
   tradeView={status:'VERIFIED',checkedAt:Date.now(),positions,history:history.slice(0,50),
    proScalperAction:events[0]?.action||null,proScalperTicker:events[0]?.ticker||null,
    heartbeatStatus:heartbeat?.status||null};
  }catch(error){tradeView={status:'UNAVAILABLE',reason:/^[A-Z0-9_:.-]{2,80}$/.test(error.message||'')?error.message:'ACCOUNT_SNAPSHOT_UNAVAILABLE',positions:[],history:[]};}
  return json({platform:'NETLIFY',enabled:state.enabled===true&&state.manualArmVersion===1&&!await repo.stopped(),
   protectionOnly:state.protectionOnly===true&&!await repo.stopped(),stopped:await repo.stopped(),busy:!!lock,limits:capped(state.limits||CAPS),risk:state.risk||null,
   lastReconciledAt:state.lastReconciledAt||null,heartbeat:heartbeat?{...heartbeat,result:heartbeat}:null,schedulerHeartbeat,engine:'NETLIFY_NATIVE_V1',
   canArm:true,failures:[],entryMode:state.entryMode||'balanced',manualStartAvailable:true,liveOrdersRequireAuthenticatedKalshi:true,tradeView});
 }
 if(req.method!=='POST')fail(405,'Method not allowed');
 if(req.headers.get('origin')!==new URL(req.url).origin)fail(403,'Origin mismatch');
 if(!req.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail(415,'JSON required');
 const body=await req.json();
 if(body.action==='scalper-event')return json(await trader.accept(body.signal));
 if(body.action==='tick')return json(await trader.tick());
 const action=body.action==='force-start'?'start':body.action;
 if(action==='force-flat-check')await repo.stop();
 if(!['start','stop','emergency-stop','configure','set-entry-amount','reconcile','force-flat-check'].includes(action))fail(400,'Invalid action');
 if(action==='start'&&!['START_REAL_MONEY_WITH_LIMITS','FORCE_START_REAL_MONEY_WITH_LIMITS'].includes(body.confirmation))
  return json({enabled:false,error:'EXPLICIT_LIVE_CONFIRMATION_REQUIRED'},409);
 if(action==='stop'||action==='emergency-stop')await repo.stop();
 // Recover only an abandoned execution lease after the stop fence, worker
 // heartbeat and a fresh complete Kalshi snapshot prove it is safe.
 if(action==='start'||action==='force-flat-check'||action==='reconcile'){
  const beforeRecovery=await repo.read();
  const staleLock=beforeRecovery.lock&&Number.isFinite(beforeRecovery.lock.at)&&Date.now()-beforeRecovery.lock.at>=300000;
  const unresolvedBefore=(beforeRecovery.state.intents||[]).some(i=>!['RECONCILED','ABORTED'].includes(i.status));
  let exchangeSnapshot=null;
  if(staleLock&&(beforeRecovery.state.enabled===true||(!beforeRecovery.state.protectionOnly&&unresolvedBefore))){
   try{
    const readClient=await trader.client(false);
    exchangeSnapshot=await readClient.snapshot({includeTickers:[...new Set((beforeRecovery.state.intents||[]).map(i=>i.ticker).filter(Boolean))]});
   }catch(error){
    return json({enabled:false,error:'STALE_LOCK_EXCHANGE_VERIFICATION_FAILED',
     reason:/^[A-Z0-9_:.-]{2,80}$/.test(error.message||'')?error.message:'KALSHI_SNAPSHOT_UNAVAILABLE'},409);
   }
  }
  const recovery=await repo.recoverStaleLock({maxAgeMs:300000,exchangeSnapshot,allowVerifiedFlatReset:action==='force-flat-check'});
  if(!recovery.recovered&&!['NO_LOCK','LOCK_NOT_STALE'].includes(recovery.reason))
   return json({enabled:false,error:recovery.reason,reason:recovery.reason},409);
 }
 const startFence=action==='start'?await repo.fence():null;
 let session;
 const acquireAttempts=action==='force-flat-check'?61:1;
 for(let attempt=1;attempt<=acquireAttempts;attempt++){
  try{session=await repo.acquire();break;}catch(error){
   if(error.message!=='EXECUTION_BUSY'||attempt===acquireAttempts)throw error;
   await new Promise(resolve=>setTimeout(resolve,250));
  }
 }
 if(!session)fail(409,'EXECUTION_BUSY');
 try{
  const state=session.state;
  if(action==='set-entry-amount'){
   const amountCents=body.amountCents;
   if(!Number.isSafeInteger(amountCents)||amountCents<1||amountCents>10000)fail(400,'ENTRY_AMOUNT_OUT_OF_RANGE');
   const limits=capped({...state.limits,entryAmountCents:amountCents});
   validateLimits(limits);
   state.limits=limits;
   await session.persist(state);
   return json({ok:true,enabled:state.enabled===true&&state.manualArmVersion===1&&!await repo.stopped(),
    limits:state.limits,amountCents:state.limits.entryAmountCents});
  }
  if(action==='configure'){
   if(state.enabled||!await repo.stopped())fail(409,'Stop before changing limits');
   const requested=body.limits||{};const limits=capped({...state.limits,...requested});
   validateLimits(limits);state.limits=limits;
   if(body.entryMode!==undefined){if(!['easy','balanced','extreme'].includes(body.entryMode))fail(400,'Invalid entry mode');state.entryMode=body.entryMode;}
   await session.persist(state);return json({ok:true,limits:state.limits,entryMode:state.entryMode||'balanced'});
  }
  if(action==='reconcile'||action==='force-flat-check'){
   // A force-flat check stops new entries first, then trusts only a fresh,
   // complete production Kalshi snapshot. It never closes or deletes exchange trades.
   if(action==='force-flat-check'&&state.enabled){state.enabled=false;state.stopped=true;}
   const exchange=await trader.client(false),snapshot=await exchange.snapshot({includeTickers:[...new Set((state.intents||[]).map(i=>i.ticker).filter(Boolean))]});
   if(action==='force-flat-check'){
    if(!snapshot?.complete||!Number.isFinite(snapshot.at)||Date.now()-snapshot.at<0||Date.now()-snapshot.at>10000)
     fail(409,'KALSHI_SNAPSHOT_NOT_FRESH_OR_COMPLETE');
    const open=(snapshot.positions||[]).filter(p=>Math.abs(Number(p.position_fp??p.position))>1e-7);
    const resting=(snapshot.orders||[]).filter(o=>o.status==='resting');
    if(open.length||resting.length)return json({verifiedFlat:false,reason:open.length?'KALSHI_OPEN_POSITIONS':'KALSHI_RESTING_ORDERS',
      openPositions:open.map(p=>({ticker:p.ticker,quantity:p.position_fp??p.position})),
      restingOrders:resting.map(o=>({ticker:o.ticker,orderId:o.order_id}))},409);
    // Exchange flatness is authoritative for current exposure. Do not run the
    // historical settlement ledger through this reset path: a stale/mismatched
    // settlement must not prevent a fresh, independently verified flat state.
    // Preserve all prior intents in an archive and keep raw exchange evidence.
    const previousIntents=Array.isArray(state.intents)?state.intents:[];
    state.archivedIntents=[...(state.archivedIntents||[]),...previousIntents];
    const ids=new Set([...state.archivedIntents,...previousIntents].map(i=>i.id).filter(Boolean));
    const orderIds=new Set([...state.archivedIntents,...previousIntents].map(i=>i.orderId).filter(Boolean));
    state.evidence=structuredClone({
     orders:(snapshot.orders||[]).filter(o=>ids.has(o.client_order_id)||orderIds.has(o.order_id)),
     fills:(snapshot.fills||[]).filter(f=>orderIds.has(f.order_id)),
     settlements:(snapshot.settlements||[]).filter(x=>[...state.archivedIntents,...previousIntents].some(i=>i.ticker===x.ticker))
    });
    state.intents=[];
    state.risk={day:new Date().toISOString().slice(0,10),dailyLossCents:state.risk?.dailyLossCents??0,openCostCents:0,open:[]};
    state.enabled=false;state.stopped=true;state.scalperEvents={};
    state.lastReconciledAt=Date.now();
    state.riskArchiveCutoffAt=snapshot.at;
    await session.persist(state);
    return json({verifiedFlat:true,status:'ACCOUNT_VERIFIED_FLAT',risk:state.risk,checkedAt:state.lastReconciledAt,
      archivedIntentCount:state.archivedIntents.length,historyPreserved:true});
   }
   let settlementRecovered=false;
   try{reconcile(state,snapshot);}
   catch(error){
    if(!['SETTLEMENT_REVENUE_MISMATCH','SETTLEMENT_MISMATCH'].includes(error.message)||!resetSettlementBlockerWhenFlat(state,snapshot))throw error;
    settlementRecovered=true;
   }
   state.risk=accountRisk(state,snapshot);state.lastReconciledAt=Date.now();
   await session.persist(state);
   return json({reconciled:true,settlementRecovered,risk:state.risk,checkedAt:state.lastReconciledAt});
  }
  if(action==='start'){
   // Require a fresh, complete authenticated production snapshot before arming.
   const exchange=await trader.client(false),snapshot=await exchange.snapshot({includeTickers:[...new Set((state.intents||[]).map(i=>i.ticker).filter(Boolean))]});
   try{reconcile(state,snapshot);}
   catch(error){
    // FORCE START may archive stale bot-side blockers only when a fresh, complete Kalshi snapshot proves flat and has no resting orders. The helper preserves historical evidence.
    if(!resetSettlementBlockerWhenFlat(state,snapshot))throw error;
   }
   state.risk=accountRisk(state,snapshot);
   state.lastReconciledAt=Date.now();
   const limits=capped(state.limits||CAPS);validateLimits(limits);state.limits=limits;
   await repo.startFence(startFence);
   state.manualArmVersion=1;state.scalperArmedAt=Date.now();state.scalperEvents={};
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
}catch(e){if(e?.message==='EXECUTION_BUSY')return json({error:'EXECUTION_BUSY',message:'A prior trading worker still holds the execution lock. No account reset was performed.'},409);if(e?.message==='KALSHI_HTTP_429')return json({error:'KALSHI_HTTP_429',message:'Kalshi rate-limited the account snapshot. No account reset was performed; wait briefly and retry.'},503);return errorResponse(e)}};
