// Isolated execution state machine. No imports from or writes to paper/flip history.
import {randomUUID} from 'node:crypto';
import {accountRisk,settlementFor} from './live-accounting.mjs';
export const REQUIRED_CHECKS=['authentication','orderLifecycle','partialFills','positionReconciliation','concurrentSpending','emergencyCancellation','workerHeartbeat','ownerIsolation'];
export function releaseFailures(evidence,commit,now=Date.now()){
 return REQUIRED_CHECKS.filter(k=>!commit||evidence?.commit!==commit||evidence?.checks?.[k]!==true||!Number.isFinite(evidence?.at)||now-evidence.at<0||now-evidence.at>3600000);
}
export const ENTRY_MODES=Object.freeze({easy:70,balanced:60,extreme:0});
// Absolute server-side ceilings. Persisted owner settings may be stricter, never looser.
export const HARD_RISK_CAPS=Object.freeze({orderCents:10000,dailyCents:10000,lossCents:10000,maxPositions:5,exposureCents:10000});

// Record one immutable Pro Scalper entry direction per 15-minute ticker.
// Terminal exits may follow only for that same locked side; HOLD is telemetry,
// never an exit instruction, and cannot overwrite a terminal exit.
export function recordScalperEvent(state, signal, now=Date.now()) {
 const {ticker,side,stage,action,entry,exitBid,at,expiresAt}=signal??{};
 if(typeof ticker!=='string'||!['up','down'].includes(side)||
    !['entry','exit'].includes(stage)||!Number.isFinite(at)||at>now||
    !Number.isFinite(expiresAt)||expiresAt<=now||expiresAt-at>900000||
    !(Number.isFinite(entry)&&entry>0&&entry<100))return {status:'REJECTED_INVALID_OR_STALE_SIGNAL'};
 const normalized=stage==='entry'?'BUY '+side.toUpperCase():action+' '+side.toUpperCase();
 const entryKey='entry:'+ticker, exitKey='exit:'+ticker;
 state.scalperEvents??={};
 const locked=state.scalperEvents[entryKey];
 if(stage==='entry'){
  if(locked){
   if(locked.side!==side||locked.action!=='BUY '+side.toUpperCase())
    return {status:'ROUND_DIRECTION_LOCKED',ticker,lockedSide:locked.side};
   if(locked.at===at)return {status:'DUPLICATE_RETRY',ticker};
   return {status:'ROUND_ENTRY_ALREADY_RECORDED',ticker,lockedSide:locked.side};
  }
  state.scalperEvents[entryKey]={ticker,side,stage,action:normalized,entryReference:entry,expiresAt,at,receivedAt:now,source:'pro-scalper'};
  return {status:'RECORDED',ticker,side};
 }
 if(!locked||locked.side!==side)return {status:'EXIT_DOES_NOT_MATCH_LOCKED_ENTRY',ticker};
 if(!['HOLD','TAKE PROFIT','SELL FAST','TIME EXIT','EXIT'].includes(action)||
    action!=='HOLD'&&(!Number.isFinite(exitBid)||exitBid<=0||exitBid>100))
  return {status:'REJECTED_INVALID_EXIT',ticker};
 const prior=state.scalperEvents[exitKey];
 const priorTerminal=prior&&prior.action!=='HOLD '+side.toUpperCase();
 if(priorTerminal)return prior.at===at&&prior.action===normalized
  ?{status:'DUPLICATE_RETRY',ticker}:{status:'TERMINAL_EXIT_PRESERVED',ticker,action:prior.action};
 if(prior&&prior.at>=at)return prior.at===at&&prior.action===normalized
  ?{status:'DUPLICATE_RETRY',ticker}:{status:'DUPLICATE_OR_OLDER_SIGNAL',ticker};
 state.scalperEvents[exitKey]={ticker,side,stage,action:normalized,entryReference:entry,exitBid,expiresAt,at,receivedAt:now,source:'pro-scalper'};
 return {status:'RECORDED',ticker,side};
}

export function entryPriceMatchesSignal(signal,quote,side,maxSlippageCents=2){
 const reference=Number(signal?.entryReference??signal?.entry);
 const ask=quote?.[side+'Ask'];
 return ['up','down'].includes(side)&&Number.isFinite(reference)&&reference>0&&reference<100&&
  Number.isFinite(ask)&&ask>0&&ask<100&&Number.isFinite(maxSlippageCents)&&maxSlippageCents>=0&&
  ask<=reference+maxSlippageCents;
}

export function qualifiesLiveEntry(signal,mode='balanced'){
 return Object.hasOwn(ENTRY_MODES,mode)&&signal.roundAssessment?.entryQualified===true&&
  ['BUY UP','BUY DOWN'].includes(signal.action)&&signal.entryGate?.finalAction===signal.action&&
  Number.isFinite(signal.score)&&signal.score>=ENTRY_MODES[mode];
}
export function initialState(){return {enabled:false,stopped:true,intents:[],limits:{orderCents:10000,entryAmountCents:2000,dailyCents:10000,lossCents:10000,maxPositions:5,exposureCents:10000,profitPct:15,stopPct:8,trailPct:4,trailActivationPct:5},spent:{}};}
export function validateLimits(l){
 for(const key of ['orderCents','entryAmountCents','dailyCents','lossCents','exposureCents','maxPositions','profitPct','stopPct'])if(!Number.isSafeInteger(l?.[key])||l[key]<=0)throw Error('INVALID_LIMIT_'+key);
 for(const key of ['trailPct','trailActivationPct'])if(l[key]!==undefined&&(!Number.isSafeInteger(l[key])||l[key]<1||l[key]>100))throw Error('INVALID_LIMIT_'+key);
 if(l.unlimitedBudgets!==undefined&&typeof l.unlimitedBudgets!=='boolean')throw Error('INVALID_BUDGET_MODE');
 if(l.unlimitedBudgets)throw Error('UNLIMITED_BUDGETS_NOT_ALLOWED');
 if(l.orderCents>10000||l.entryAmountCents>10000||l.dailyCents>10000||l.lossCents>10000||l.exposureCents>10000||l.maxPositions>5||l.profitPct>100||l.stopPct>100)throw Error('LIMIT_OUT_OF_RANGE');return l;
}
export function makeOrder({ticker,side,action,qty,priceCents,id=randomUUID(),exchangeIndex=0,subaccount=0}){
 if(!/^[A-Z0-9-]{4,100}$/.test(ticker)||!['up','down'].includes(side)||!['buy','sell'].includes(action)||!Number.isFinite(qty)||qty<.01||Math.abs(qty*100-Math.round(qty*100))>1e-7||!Number.isSafeInteger(priceCents)||priceCents<1||priceCents>99||!Number.isSafeInteger(exchangeIndex)||exchangeIndex<0||!Number.isSafeInteger(subaccount)||subaccount<0||subaccount>63)throw Error('INVALID_ORDER');
 return {ticker,client_order_id:id,exchange_index:exchangeIndex,side:(side==='up')===(action==='buy')?'bid':'ask',count:qty.toFixed(2),price:((side==='up'?priceCents:100-priceCents)/100).toFixed(4),time_in_force:'immediate_or_cancel',self_trade_prevention_type:'taker_at_cross',post_only:false,cancel_order_on_pause:true,reduce_only:action==='sell',subaccount};
}
const fresh=(at,now)=>Number.isFinite(at)&&now-at>=0&&now-at<=10000;
export function reconcile(state,snapshot,now=Date.now()){
 if(!snapshot?.complete||!fresh(snapshot.at,now)||!Number.isSafeInteger(snapshot.balanceCents)||snapshot.balanceCents<0||!['orders','fills','positions'].every(k=>Array.isArray(snapshot[k])))throw Error('INCOMPLETE_ACCOUNT_SNAPSHOT');
 // Preserve verified terminal evidence before the exchange moves it to historical storage.
 const cached=state.evidence||{orders:[],fills:[],settlements:[]};
 for(const [field,id] of [['orders','order_id'],['fills','fill_id'],['settlements','ticker']]){
  const key=x=>field==='fills'?(x.fill_id||x.trade_id):x[id];
  const incoming=snapshot[field]||[],seen=new Set(incoming.map(key));
  // Previously verified economic facts must never be silently replaced.
  const facts=field==='fills'?['order_id','ticker','market_ticker','count_fp','count','yes_price_dollars','fee_cost','created_time','side','action','book_side','subaccount_number','exchange_index']:
   field==='orders'?['client_order_id','ticker','fill_count_fp','fill_count','status']:
   ['ticker','market_result','yes_count_fp','no_count_fp','revenue','fee_cost','settled_time'];
  const previous=new Map((cached[field]||[]).map(x=>[key(x),x]));
  for(const item of incoming){const old=previous.get(key(item));if(old&&(facts.some(k=>old[k]!==item[k])||field==='fills'&&old.outcome_side!=null&&item.outcome_side!=null&&old.outcome_side!==item.outcome_side))throw Error('CONFLICTING_CACHED_'+field.toUpperCase());}

  snapshot[field]=[...incoming,...(cached[field]||[]).filter(x=>!seen.has(key(x)))];
 }
 const orders=new Map(),fills=new Map(),positions=new Map();
 for(const order of snapshot.orders){if(!order.order_id||orders.has(order.order_id))throw Error('DUPLICATE_OR_INVALID_ORDER');orders.set(order.order_id,order);}
 for(const fill of snapshot.fills){const id=fill.fill_id||fill.trade_id;if(!id||!fill.order_id)throw Error('INVALID_FILL');if(fills.has(id)&&JSON.stringify(fills.get(id))!==JSON.stringify(fill))throw Error('CONFLICTING_FILL');fills.set(id,fill);}
 for(const p of snapshot.positions){const qty=Number(p.position_fp??p.position);if(!p.ticker||!Number.isFinite(qty)||positions.has(p.ticker))throw Error('INVALID_POSITION');positions.set(p.ticker,qty);}
 const quantities=new Map();
 for(const intent of state.intents){
  if(intent.status==='ABORTED')continue;
  const matches=[...orders.values()].filter(o=>intent.manualExit===true?o.order_id===intent.orderId:o.client_order_id===intent.id);
  if(matches.length!==1){if(intent.status!=='PREPARED')throw Error('UNRESOLVED_ORDER_'+intent.id);continue;}
  const o=matches[0];if(o.ticker!==intent.ticker)throw Error('ORDER_TICKER_MISMATCH');
  const ownFills=[...fills.values()].filter(f=>f.order_id===o.order_id);
  const count=ownFills.reduce((n,f)=>{const q=Number(f.count_fp??f.count);if(!Number.isFinite(q)||q<=0)throw Error('INVALID_FILL_COUNT');return n+q;},0);
  const reported=Number(o.fill_count_fp??o.fill_count);
  if(!Number.isFinite(reported)||Math.abs(count-reported)>1e-7||count>intent.qty+1e-7)throw Error('FILL_COUNT_MISMATCH');
  if(!['executed','canceled'].includes(o.status))throw Error('ORDER_NOT_TERMINAL');
  intent.status='RECONCILED';intent.filled=count;intent.orderId=o.order_id;
  quantities.set(intent.ticker,(quantities.get(intent.ticker)||0)+count*(intent.side==='up'?1:-1)*(intent.action==='buy'?1:-1));
 }
 const manualExitTickers=new Set(state.intents.filter(intent=>intent.manualExit===true&&intent.status==='RECONCILED').map(intent=>intent.ticker));
 // A settlement only closes a non-zero bot position. Old settlement rows for a ticker
 // whose fills already net to flat are historical evidence, not a new trade or exposure.
 for(const [ticker,qty] of quantities){if(Math.abs(qty)>1e-7&&settlementFor(snapshot,ticker,qty,{manualExit:manualExitTickers.has(ticker)}))quantities.set(ticker,0);}
 // A verified manual exit is an exchange-side sell that is not represented
 // by a bot intent. Reconstruct it from historical fills + terminal order data,
 // then rerun reconciliation so the account is flat before any new entry.
 // Never infer an exit from a zero position alone.
 for(const [ticker,qty] of positions){
  const exchangeQuantity=qty,botQuantity=quantities.get(ticker)||0;
  if(Math.abs(exchangeQuantity-botQuantity)>1e-7){
   const mismatch={ticker,botQuantity,exchangeQuantity};
   if(reconcileManualExit(state,snapshot,mismatch,now))return reconcile(state,snapshot,now);
   throw Object.assign(Error('POSITION_MISMATCH_'+ticker),{positionMismatch:mismatch});
  }
 }
 for(const [ticker,qty] of quantities){
  const exchangeQuantity=positions.get(ticker)||0,botQuantity=qty;
  if(Math.abs(botQuantity-exchangeQuantity)>1e-7){
   const mismatch={ticker,botQuantity,exchangeQuantity};
   if(reconcileManualExit(state,snapshot,mismatch,now))return reconcile(state,snapshot,now);
   throw Object.assign(Error('POSITION_MISSING_'+ticker),{positionMismatch:mismatch});
  }
 }
 if(snapshot.orders.some(o=>o.status==='resting'&&!state.intents.some(i=>i.id===o.client_order_id)))throw Error('UNMANAGED_RESTING_ORDER');
 const evidenceIntents=[...(state.archivedIntents||[]),...state.intents];
 const ids=new Set(evidenceIntents.map(i=>i.id)),orderIds=new Set(evidenceIntents.map(i=>i.orderId)),tickers=new Set(evidenceIntents.map(i=>i.ticker));
 state.evidence=structuredClone({orders:[...orders.values()].filter(o=>(ids.has(o.client_order_id)||orderIds.has(o.order_id))&&['executed','canceled'].includes(o.status)),fills:[...fills.values()].filter(f=>orderIds.has(f.order_id)),settlements:(snapshot.settlements||[]).filter(s=>tickers.has(s.ticker))});
 return {positions,orders,fills};
}
export function exitAction({entryCents,bidCents,peakCents=entryCents,profitPct,stopPct,trailPct=4,trailActivationPct=5}){
 if(![entryCents,bidCents,peakCents,profitPct,stopPct].every(Number.isFinite)||entryCents<=0||bidCents<=0)return null;
 const roi=(bidCents-entryCents)/entryCents*100;
 return roi<=-stopPct?'STOP_LOSS':roi>=profitPct?'TAKE_PROFIT':peakCents>=entryCents*(1+trailActivationPct/100)&&bidCents<=peakCents*(1-trailPct/100)?'TRAILING_EXIT':null;
}
// persist must use a compare-and-swap transaction. Never retry a timed-out POST.
export async function submitIntent({state,client,persist,checkStopped,snapshot,signal,quote,action='buy',position,entryPriceCents,trialCaps=false,now=Date.now(),clock=Date.now}){
 validateLimits(state.limits);
 if((!state.enabled&&!(action==='sell'&&state.protectionOnly===true))||state.stopped||await checkStopped())throw Error('TRADING_STOPPED');
 reconcile(state,snapshot,now);
 if(state.intents.some(i=>!['RECONCILED','ABORTED'].includes(i.status)))throw Error('PENDING_INTENT');
 if(!fresh(quote?.at,now)||quote.ticker!==signal?.ticker||!fresh(signal?.at,now)||(!Number.isFinite(quote.expiresAt)||quote.expiresAt<=now))throw Error('STALE_OR_WRONG_MARKET');
 const side=action==='sell'?position?.side:signal.action==='BUY UP'?'up':signal.action==='BUY DOWN'?'down':null;
 const price=action==='buy'?(Number.isSafeInteger(entryPriceCents)?entryPriceCents:quote[side+'Ask']):quote[side+'Bid'];
 const orderCap=Math.min(state.limits.orderCents,HARD_RISK_CAPS.orderCents,trialCaps?100:Infinity);
 const entryBudget=Math.min(state.limits.entryAmountCents??2000,orderCap,snapshot.balanceCents);
 const qty=action==='sell'?position?.qty:Math.floor(entryBudget/(price+10));
 if(action==='buy'&&!(qty>=1))throw Error('SPENDING_LIMIT');
 const order=makeOrder({ticker:quote.ticker,side,action,qty,priceCents:price,exchangeIndex:Number.isSafeInteger(quote.exchangeIndex)?quote.exchangeIndex:0});
 if(action==='buy'&&state.intents.some(i=>i.ticker===quote.ticker&&i.action==='buy'))throw Error('ROUND_ALREADY_ENTERED');
 const open=snapshot.positions.filter(p=>Number(p.position_fp??p.position)!==0);
 if(action==='sell'){
  const actual=Number(open.find(p=>p.ticker===quote.ticker)?.position_fp??open.find(p=>p.ticker===quote.ticker)?.position);
  if(!Number.isFinite(actual)||Math.sign(actual)!==(side==='up'?1:-1)||qty>Math.abs(actual))throw Error('SELL_EXCEEDS_POSITION');
 }else if(open.length>=Math.min(state.limits.maxPositions,HARD_RISK_CAPS.maxPositions))throw Error('POSITION_LIMIT');
 const day=new Date(now).toISOString().slice(0,10),reserve=action==='buy'?Math.ceil(qty*price+qty*10):0;
 const dailyLimit=Math.min(state.limits.dailyCents,HARD_RISK_CAPS.dailyCents,trialCaps?500:Infinity);
 const risk=accountRisk(state,snapshot,now);
 if(action==='buy'&&risk.dailyLossCents+risk.openCostCents+reserve>Math.min(state.limits.lossCents,HARD_RISK_CAPS.lossCents,trialCaps?300:Infinity))throw Error('DAILY_LOSS_LIMIT');
 if(action==='buy'&&risk.openCostCents+reserve>Math.min(state.limits.exposureCents??10000,HARD_RISK_CAPS.exposureCents,trialCaps?500:Infinity))throw Error('EXPOSURE_LIMIT');
 if(action==='buy'&&quote.expiresAt-now<(signal.source==='cross-coin'?60000:75000))throw Error('LATE_ENTRY');
 const ask=quote[side+'Ask'],bid=quote[side+'Bid'];
 if(action==='buy'&&(!Number.isFinite(ask)||!Number.isFinite(bid)||bid<0||ask>100||ask<bid||ask-bid>5||price<ask||price>100))throw Error('INVALID_SPREAD');
 if(action==='buy'&&(reserve>orderCap||reserve+(state.spent[day]||0)>dailyLimit||reserve>snapshot.balanceCents))throw Error('SPENDING_LIMIT');
 // Conservative budget includes a 10-cent per-contract fee reserve and is never released on retries.
 const intent={id:order.client_order_id,ticker:quote.ticker,side,action,qty,priceCents:price,reserve,day,source:signal.source,status:'PREPARED',at:now};
 state.intents.push(intent);state.spent[day]=(state.spent[day]||0)+reserve;await persist(state);
 if(await checkStopped()){intent.status='ABORTED';await persist(state);throw Error('STOPPED_BEFORE_SUBMISSION');}
 intent.status='SUBMITTING';await persist(state);
 const stopped=await checkStopped(),submitAt=clock();
 if(stopped||!fresh(quote.at,submitAt)||!fresh(signal.at,submitAt)||!fresh(snapshot.at,submitAt)||quote.expiresAt<=submitAt||
   (action==='buy'&&(quote.expiresAt-submitAt<(signal.source==='cross-coin'?60000:75000)||new Date(submitAt).toISOString().slice(0,10)!==day))){
  intent.status='ABORTED';await persist(state);
  throw Error(stopped?'STOPPED_BEFORE_SUBMISSION':'STALE_BEFORE_SUBMISSION');
 }
 try{const result=await client.create(order);intent.orderId=result.order?.order_id||result.order_id;intent.status='AWAITING_RECONCILIATION';await persist(state);return intent;}
 catch(error){
  // HTTP 429 is an explicit exchange rejection: no order was accepted.
  // Release this unsubmitted reservation and let the retained official signal
  // retry on the next worker tick. A timeout/5xx remains ambiguous and must
  // keep the trader stopped until the exchange outcome is reconciled.
  const rejected=/^KALSHI_HTTP_(\d{3})$/.exec(error?.message||'');
  const status=rejected?Number(rejected[1]):null;
  // A received 4xx response (except timeout/early-data) is a definite
  // exchange rejection, not an ambiguous order. Release the reservation and
  // let the armed worker report/wait for the specific fix. Never retry a POST
  // whose outcome is unknown (network failure, timeout, or 5xx).
  if(status>=400&&status<500&&![408,425].includes(status)){
   state.intents=state.intents.filter(item=>item.id!==intent.id);
   state.spent[day]=Math.max(0,(state.spent[day]||0)-reserve);
   await persist(state);
   throw error;
  }
  intent.status='UNKNOWN';state.enabled=false;state.stopped=true;await persist(state);
  throw Error('ORDER_OUTCOME_UNKNOWN_RECONCILE_REQUIRED');
 }
}
export async function emergencyStop({state,client,persist}){
 state.enabled=false;state.stopped=true;await persist(state);
 const failures=[];let snapshot;
 try{snapshot=await client.snapshot();}catch{throw Error('STOPPED_CANCELLATION_SNAPSHOT_FAILED');}
 if(snapshot?.complete!==true||!Array.isArray(snapshot.orders))throw Error('STOPPED_CANCELLATION_SNAPSHOT_FAILED');
 const own=new Set(state.intents.map(i=>i.id));
 for(const o of snapshot.orders.filter(o=>o.status==='resting'&&own.has(o.client_order_id))){try{await client.cancel(o);}catch{failures.push(o.order_id);}}
 let after;try{after=await client.snapshot();}catch{throw Error('STOPPED_CANCELLATION_UNVERIFIED');}
 if(after?.complete!==true||!Array.isArray(after.orders))throw Error('STOPPED_CANCELLATION_UNVERIFIED');
 const remaining=after.orders.filter(o=>o.status==='resting'&&own.has(o.client_order_id)).map(o=>o.order_id);
 if(failures.length||remaining.length)throw Error('STOPPED_CANCEL_FAILED:'+Array.from(new Set([...failures,...remaining])).join(','));
 if(state.intents.some(i=>['SUBMITTING','UNKNOWN','AWAITING_RECONCILIATION'].includes(i.status))){
  try{reconcile(state,after);}catch{throw Error('STOPPED_ORDER_OUTCOME_UNRESOLVED');}
  await persist(state);
 }
 return {stopped:true,cancelled:true,positionsClosed:false};
}

export function reconcileManualExit(state,snapshot,mismatch,now=Date.now()){
 const {ticker,botQuantity,exchangeQuantity,invalidTime,invalidResult}=mismatch;
 if(exchangeQuantity!==0||!botQuantity||invalidTime||invalidResult||snapshot.orders.some(order=>order.ticker===ticker&&order.status==='resting'))return false;
 const intents=state.intents.filter(intent=>intent.ticker===ticker&&intent.status!=='ABORTED');
 if(intents.some(intent=>intent.status!=='RECONCILED'))return false;
 const filledIntents=intents.filter(intent=>intent.filled!==0);
 const [buy]=filledIntents;
 if(filledIntents.length!==1||buy.action!=='buy'||buy.filled!==Math.abs(botQuantity))return false;
 const side=botQuantity>0?'yes':'no';
 if(buy.side!==(side==='yes'?'up':'down'))return false;
 const settlement=(snapshot.settlements||[]).find(item=>item.ticker===ticker);
 const settledAt=settlement?Date.parse(settlement.settled_time):now;
 const fills=snapshot.fills.filter(fill=>(fill.ticker||fill.market_ticker)===ticker);
 const entryFills=fills.filter(fill=>fill.order_id===buy.orderId);
 const exitFills=fills.filter(fill=>fill.order_id!==buy.orderId);
 if(!entryFills.length||!exitFills.length)return false;
 const entryAt=Math.max(...entryFills.map(fill=>Date.parse(fill.created_time)));
 const orderId=exitFills[0].order_id;
 if(!orderId||state.intents.some(intent=>intent.orderId===orderId))return false;
 const exitOrder=snapshot.orders.find(order=>order.order_id===orderId&&order.ticker===ticker);
 if(!exitOrder||!['executed','canceled'].includes(exitOrder.status))return false;
 if(!exitFills.every(fill=>{
  const at=Date.parse(fill.created_time),qty=Number(fill.count_fp??fill.count);
  // Kalshi portfolio fills encode the sold contract as action=sell
  // with side equal to the held outcome (yes for UP, no for DOWN).
  const closesPosition=fill.action==='sell'&&fill.side===side;
  return fill.order_id===orderId&&closesPosition&&
   Number.isFinite(qty)&&qty>0&&at>entryAt&&at<=settledAt&&at<=now;
 }))return false;
 const quantity=exitFills.reduce((sum,fill)=>sum+Number(fill.count_fp??fill.count),0);
 if(Math.abs(quantity-buy.filled)>1e-7)return false;
 const repaired=structuredClone(state),evidence=structuredClone(snapshot);
 repaired.intents.push({id:'manual-exit:'+orderId,orderId,ticker,side:buy.side,action:'sell',
  qty:quantity,status:'AWAITING_RECONCILIATION',manualExit:true,at:Math.min(...exitFills.map(fill=>Date.parse(fill.created_time)))});
 try{reconcile(repaired,evidence,now);}catch(error){
  const next=error.settlementMismatch||error.positionMismatch;
  if(!next||next.ticker===ticker||!reconcileManualExit(repaired,evidence,next,now))throw error;
 }
 accountRisk(repaired,evidence,now);
 Object.assign(state,repaired);
 Object.assign(snapshot,evidence);
 return true;
}
