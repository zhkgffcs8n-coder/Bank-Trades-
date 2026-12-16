import {reconcile,submitIntent,emergencyStop,exitAction} from './live-execution.mjs';
import {accountRisk} from './live-accounting.mjs';
// Retry temporary quote-service failures without allowing additional exposure.
// Authentication and data-integrity failures still trip the execution stop.
const temporaryQuoteError=e=>/^KALSHI_HTTP_(429|500|502|503|504)$/.test(e?.message||'')||['AbortError','TimeoutError'].includes(e?.name);
async function safeQuote(quoteFor,ticker,waitForDependencies){
 try{return await quoteFor(ticker)}catch(e){if(temporaryQuoteError(e)||waitForDependencies&&e instanceof TypeError)return null;throw e}
}
export async function runLiveCycle({repo,client,signals,quoteFor,canTrade,championMode=false,waitForDependencies=false,signalStatus=()=>null,now=Date.now()}){
 const session=await repo.acquire(),state=session.state,persist=session.persist;
 try{
  // A stop blocks entries immediately, but does not claim cancellation while an order is unknown.
  if(await repo.stopped()||state.stopped||!(typeof canTrade==='function'?canTrade(state):canTrade)){
   state.enabled=false;state.stopped=true;await persist(state);
   if(!state.intents.length)return {status:'STOPPED',cancelled:true};
   try{reconcile(state,await client.snapshot());await persist(state);}catch{}
   return {status:'STOPPED',...await emergencyStop({state,client,persist})};
  }
  // Resolve the already-issued Pro Scalper decision and fetch its executable
  // quote while the authenticated account snapshot is loading. Both are
  // read-only; submission still waits for the complete snapshot and all risk
  // and reconciliation checks below.
  const decisions=championMode?await signals(state):null;
  const entryCandidate=decisions?.find(signal=>
   ['BUY UP','BUY DOWN'].includes(signal.action)&&
   !state.intents.some(i=>i.ticker===signal.ticker&&i.action==='buy'));
  const entryQuotePromise=entryCandidate
   ?safeQuote(quoteFor,entryCandidate.ticker,waitForDependencies)
   :Promise.resolve(null);
  let snap,preloadedEntryQuote=null;
  try{[snap,preloadedEntryQuote]=await Promise.all([client.snapshot(),entryQuotePromise]);}catch(error){
   if(!waitForDependencies||!(temporaryQuoteError(error)||/^KALSHI_HTTP_(401|403)$/.test(error.message)||error instanceof TypeError))throw error;
   return {status:'ARMED_WAITING',reason:/^KALSHI_HTTP_/.test(error.message)?error.message:'KALSHI_SNAPSHOT_UNAVAILABLE'};
  }
  if(waitForDependencies&&!snap.complete)return {status:'ARMED_WAITING',reason:'KALSHI_SNAPSHOT_INCOMPLETE'};
  try{reconcile(state,snap);}catch(error){
   // Manual owner START may arm the strategy while a historical account
   // mismatch is being reviewed. Never submit entries against unreconciled
   // positions or settlements: keep the worker armed but waiting for the
   // explicit owner VERIFY ACCOUNT & FILLS action to resolve the discrepancy.
   if(waitForDependencies&&(error.settlementMismatch||error.settlementRevenueMismatch||error.positionMismatch||
      /^POSITION_(?:MISMATCH|MISSING)_/.test(error.message||'')||
      ['INCOMPLETE_ACCOUNT_SNAPSHOT','UNRESOLVED_ORDER','FILL_COUNT_MISMATCH','ORDER_NOT_TERMINAL',
       'UNMANAGED_RESTING_ORDER','SETTLEMENT_REVENUE_MISMATCH'].some(code=>(error.message||'').startsWith(code))))
    return {status:'ARMED_WAITING',reason:'ACCOUNT_RECONCILIATION_REQUIRED'};
   throw error;
  }
  const risk=accountRisk(state,snap);state.lastReconciledAt=Date.now();state.risk=risk;await persist(state);
  for(const p of risk.open){
   const quote=await safeQuote(quoteFor,p.ticker,waitForDependencies);
   // Missing executable exit liquidity is a degraded monitoring state, not an
   // exchange/order failure. Do not open new exposure or disable future checks.
   if(!quote||quote.ticker!==p.ticker||!Number.isFinite(quote.at)||Date.now()-quote.at<0||Date.now()-quote.at>10000||!Number.isFinite(quote[p.side+'Bid'])||quote[p.side+'Bid']<=0||!Number.isFinite(quote.expiresAt)||quote.expiresAt<=Date.now())return {status:'EXIT_QUOTE_UNAVAILABLE',ticker:p.ticker,retryRequired:true};
   state.peaks??={};state.peaks[p.ticker]=Math.max(state.peaks[p.ticker]||p.entryCents,quote[p.side+'Bid']);await persist(state);
   const side=p.side.toUpperCase();
   const source=state.intents.find(intent=>intent.ticker===p.ticker&&intent.action==='buy')?.source??'pro-scalper';
   const decision=decisions?.find(signal=>signal.ticker===p.ticker&&(signal.source??'pro-scalper')===source&&
    Number.isFinite(signal.at)&&Date.now()-signal.at>=0&&Date.now()-signal.at<=10000&&signal.action.endsWith(' '+side));
   const bid=quote[p.side+'Bid'];
   // A TAKE PROFIT call is an exit instruction, not a request to wait for
   // the signal's old quote to be revisited. Confirm the current executable bid
   // is still above the reconciled cost basis, then submit the sell at that bid.
   const netPositive=bid>p.entryCents;
   const championExit=decision&&(['SELL FAST','TIME EXIT','EXIT'].some(action=>decision.action===action+' '+side)||
    decision.action==='TAKE PROFIT '+side&&netPositive)?decision.action:null;
   // Keep the champion's profit-taking/reversal decisions intact, but add an
   // independent hard-loss backstop. This does not alter entry signals or
   // the champion replay; it only protects an already-open exchange position.
   const hardStop=championMode&&Number.isFinite(state.limits.stopPct)&&
    (bid-p.entryCents)/p.entryCents*100<=-state.limits.stopPct;
   // Position Protector is an automatic exit layer on every PRO SCALPER
   // position. It shares this reconciled position, quote, lock and submitIntent
   // path, so it cannot create a second independent sell against the same lot.
   // Champion entry/exit calls retain priority; protector profit/trailing
   // triggers are the additional backstop and never alter entry decisions.
   const protectorExit=championMode?exitAction({entryCents:p.entryCents,bidCents:bid,
    peakCents:state.peaks[p.ticker],profitPct:state.limits.profitPct,
    stopPct:state.limits.stopPct,trailPct:state.limits.trailPct,
    trailActivationPct:state.limits.trailActivationPct}):null;
   const reason=championMode?(championExit||(hardStop?'HARD_STOP_LOSS':null)||
    (protectorExit?'POSITION_PROTECTOR_'+protectorExit:null)):exitAction({...p,bidCents:quote[p.side+'Bid'],peakCents:state.peaks[p.ticker],profitPct:state.limits.profitPct,stopPct:state.limits.stopPct,trailPct:state.limits.trailPct,trailActivationPct:state.limits.trailActivationPct});
   if(reason||!state.limits.unlimitedBudgets&&risk.dailyLossCents+risk.openCostCents>=Math.min(state.limits.lossCents,championMode?300:Infinity)||quote.expiresAt-Date.now()<30000){
    const intent=await submitIntent({state,client,persist,checkStopped:repo.stopped,snapshot:await client.snapshot(),signal:{ticker:p.ticker,at:Date.now()},quote,action:'sell',position:p});
    reconcile(state,await client.snapshot());await persist(state);return {status:'EXIT_SUBMITTED',reason:reason||'RISK_OR_EXPIRY',id:intent.id};
   }
  }
  if(!state.limits.unlimitedBudgets&&risk.dailyLossCents+risk.openCostCents>=Math.min(state.limits.lossCents,championMode?300:Infinity))return {status:'RISK_LIMIT',risk};
  if(championMode&&risk.open.length)return {status:'MONITORING',risk};
  if(waitForDependencies&&snap.orders.some(order=>order.status==='resting'))return {status:'ARMED_WAITING',reason:'RESTING_ORDERS_PRESENT'};
  let waitingReason=signalStatus();
  if(!waitingReason||['SHADOW_PARITY_MATCH','OFFICIAL_SCALPER_EVENT'].includes(waitingReason))waitingReason='NO_NEW_PRO_SCALPER_ENTRY';
  for(const signal of decisions??await signals()){
   if(!['BUY UP','BUY DOWN'].includes(signal.action)||state.intents.some(i=>i.ticker===signal.ticker&&i.action==='buy'))continue;
   const quote=signal===entryCandidate?preloadedEntryQuote:await safeQuote(quoteFor,signal.ticker,waitForDependencies);if(!quote){waitingReason='ENTRY_QUOTE_UNAVAILABLE';continue;}
   // All official Pro Scalper BUY calls use the same execution checks and approved
   // 35-80c price band; no second source-specific entry veto is applied here.
   // Pro Scalper is the sole entry authority. Its accepted BUY call triggers an
   // attempt at the current executable Kalshi ask; entryReference is retained
   // for audit/display only and must not veto the official signal.
   let intent;
   try{
    // Reuse the reconciled account read when it is still fresh after quote retrieval.
    const snapshotAge=Date.now()-snap.at;
    const entrySnapshot=snap.complete===true&&snapshotAge>=0&&snapshotAge<=10000?snap:await client.snapshot();
    // A Pro Scalper call remains eligible for a short delivery/reconciliation
    // delay. Stamp execution freshness only after the current quote and complete
    // account snapshot are ready; retain the original signal time for audit.
    const executionSignal={...signal,proScalperAt:signal.proScalperAt??signal.at,at:Date.now()};
    intent=await submitIntent({state,client,persist,checkStopped:repo.stopped,snapshot:entrySnapshot,signal:executionSignal,quote,trialCaps:championMode});
   }catch(error){
    if(!waitForDependencies||!['POSITION_LIMIT','DAILY_LOSS_LIMIT','EXPOSURE_LIMIT','SPENDING_LIMIT',
     'LATE_ENTRY','INVALID_SPREAD','STALE_OR_WRONG_MARKET','STALE_BEFORE_SUBMISSION'].includes(error.message))throw error;
    return {status:'ARMED_WAITING',reason:error.message,ticker:signal.ticker,risk};
   }
   // The POST response and persisted intent are the submission evidence.
   // Reconcile the exchange fill on the next cycle instead of immediately
   // issuing another five-endpoint snapshot that can trigger Kalshi HTTP 429.
   await persist(state);return {status:'ENTRY_SUBMITTED',id:intent.id};
  }
  return waitForDependencies?{status:'ARMED_WAITING',reason:waitingReason,risk}:{status:'MONITORING',risk};
 }catch(e){state.enabled=false;state.stopped=true;state.failure=e.message;await repo.stop();await persist(state);throw e;}
 finally{
  // STOP arriving during the exchange request is drained before releasing the lock.
  try{if(await repo.stopped()&&state.intents.length){try{reconcile(state,await client.snapshot());await persist(state);}catch{}await emergencyStop({state,client,persist});}}finally{await session.release();}
 }
}
