import {randomUUID} from 'node:crypto';
import {makeOrder,exitAction} from './live-execution.mjs';

const num=(v)=>{const n=Number(v);return Number.isFinite(n)?n:NaN;};
const tickerOf=x=>x?.ticker||x?.market_ticker;
const quantityOf=x=>num(x?.position_fp??x?.position);
const fillQuantity=f=>num(f?.count_fp??f?.count);
const oppositeSide=side=>side==='yes'?'no':side==='no'?'yes':null;
const tradedSide=f=>{
 // Current Kalshi fills use outcome_side + book_side. "ask" means
 // the user sold the held outcome; outcome_side describes resulting exposure.
 if(['yes','no'].includes(f?.outcome_side)&&['bid','ask'].includes(f?.book_side))
  return f.book_side==='bid'?f.outcome_side:oppositeSide(f.outcome_side);
 // Backward compatibility for legacy fills where action/side were populated.
 if(['yes','no'].includes(f?.outcome_side)&&['buy','sell'].includes(f?.action))
  return f.action==='buy'?f.outcome_side:oppositeSide(f.outcome_side);
 if(['yes','no'].includes(f?.side))return f.side;
 return null;
};
const fillPrice=f=>{const side=tradedSide(f);return num(side==='yes'?f.yes_price_dollars:side==='no'?f.no_price_dollars:NaN);};
const fillSign=f=>{
 if(['yes','no'].includes(f?.outcome_side))return f.outcome_side==='yes'?1:-1;
 const side=tradedSide(f);return side==='yes'?1:side==='no'?-1:NaN;
};
const fillTime=f=>Date.parse(f.created_time);
const fresh=(at,now)=>Number.isFinite(at)&&now-at>=0&&now-at<=10000;

/**
 * Rebuilds the current manual position from the authenticated account's complete
 * fill ledger. Unknown/legacy-incomplete fills fail closed; exchange positions
 * are never guessed from a browser-local entry.
 */
export function deriveManualPositions(snapshot,now=Date.now()){
 if(!snapshot?.complete||!fresh(snapshot.at,now)||!Array.isArray(snapshot.positions)||!Array.isArray(snapshot.fills))
  throw Error('MANUAL_POSITION_SNAPSHOT_INCOMPLETE');
 const actual=new Map();
 for(const p of snapshot.positions){
  const q=quantityOf(p);if(!p.ticker||!Number.isFinite(q)||actual.has(p.ticker))throw Error('MANUAL_POSITION_INVALID');
  if(Math.abs(q)>1e-7)actual.set(p.ticker,{qty:q,exchangeIndex:p.exchange_index,subaccount:p.subaccount_number??0});
 }
 const byTicker=new Map();
 const ids=new Map();
 for(const f of snapshot.fills){
  const id=f.fill_id||f.trade_id,ticker=tickerOf(f);
  if(!actual.has(ticker))continue;
  const side=tradedSide(f),action=f.action,qty=fillQuantity(f),price=fillPrice(f),fee=num(f.fee_cost??f.fee_cost_dollars),at=fillTime(f);
  if(!id||!ticker||!['yes','no'].includes(side)||!['buy','sell'].includes(action)||!(qty>0)||!(price>=0&&price<=1)||!(fee>=0)||!Number.isFinite(at)||at>now)
   throw Error('MANUAL_FILL_LEDGER_INCOMPLETE');
  const prior=ids.get(id);if(prior&&JSON.stringify(prior)!==JSON.stringify(f))throw Error('MANUAL_FILL_CONFLICT');ids.set(id,f);
  if(!byTicker.has(ticker))byTicker.set(ticker,[]);
  byTicker.get(ticker).push(f);
 }
 const result=[];
 for(const [ticker,positionRecord] of actual){
  const signedQty=positionRecord.qty;
  const fills=(byTicker.get(ticker)||[]).sort((a,b)=>fillTime(a)-fillTime(b));
  if(!fills.length)throw Error('MANUAL_POSITION_COST_BASIS_UNAVAILABLE');
  let net=0,costCents=0,lastAt=0;
  for(const f of fills){
   const q=fillQuantity(f),price=fillPrice(f)*100,fee=num(f.fee_cost??f.fee_cost_dollars)*100;
   const sign=fillSign(f)*(f.action==='sell'&&['yes','no'].includes(f.outcome_side)?1:f.action==='buy'&&['yes','no'].includes(f.outcome_side)?1:f.action==='sell'?-1:1),delta=sign*q;
   lastAt=Math.max(lastAt,fillTime(f));
   if(Math.abs(net)<1e-7||Math.sign(net)===Math.sign(delta)){
    net+=delta;costCents+=q*price+fee;
   }else{
    const closed=Math.min(Math.abs(net),q),basis=costCents*closed/Math.abs(net);
    costCents=Math.max(0,costCents-basis);net+=delta;
    if(Math.abs(net)<1e-7){net=0;costCents=0;}
    else if(Math.sign(net)===Math.sign(delta))costCents=Math.max(0,q-closed)*price+fee*(q-closed)/q;
   }
  }
  if(Math.abs(net-signedQty)>1e-6)throw Error('MANUAL_POSITION_FILL_QUANTITY_MISMATCH');
  if(Math.abs(net)<1e-7||!(costCents>0))throw Error('MANUAL_POSITION_COST_BASIS_UNAVAILABLE');
  result.push({ticker,side:net>0?'up':'down',qty:Math.abs(net),costCents,entryCents:costCents/Math.abs(net),lastFillAt:lastAt,exchangeIndex:positionRecord.exchangeIndex,subaccount:positionRecord.subaccount});
 }
 for(const [ticker,record] of actual)if(!result.some(p=>p.ticker===ticker&&Math.abs(p.qty-Math.abs(record.qty))<1e-7))throw Error('MANUAL_POSITION_UNTRACKED');
 return result;
}

export function verifyManualProtectionPending(pending,snapshot,now=Date.now()){
 if(!pending)return {status:'NO_PENDING_MANUAL_EXIT'};
 if(!snapshot?.complete||!fresh(snapshot.at,now))return {status:'WAITING_FOR_FRESH_KALSHI_ACCOUNT'};
 const order=snapshot.orders.find(o=>o.client_order_id===pending.clientOrderId||o.order_id===pending.orderId);
 if(!order)return {status:'EXIT_ORDER_NOT_YET_VISIBLE'};
 if(order.ticker!==pending.ticker||!['executed','canceled'].includes(order.status))return {status:'EXIT_ORDER_NOT_TERMINAL'};
 const fills=snapshot.fills.filter(f=>f.order_id===order.order_id);
 const filled=fills.reduce((sum,f)=>sum+fillQuantity(f),0);
 const reported=num(order.fill_count_fp??order.fill_count);
 if(!Number.isFinite(reported)||Math.abs(filled-reported)>1e-7||filled>pending.qty+1e-7)return {status:'EXIT_FILL_RECONCILIATION_PENDING'};
 const entryOutcome=pending.side==='up'?'yes':'no';
 // Current Kalshi fills: book_side=ask means this fill sold the held
 // outcome, while outcome_side describes the resulting exposure (opposite).
 // Legacy action/side fields remain a fallback for older API payloads.
 const expectedExposure=oppositeSide(entryOutcome);
 const expectedBookSide=expectedExposure==='yes'?'bid':'ask';
 const wrongDirection=fills.some(f=>{
  // Kalshi's current schema: outcome_side is the exposure left by this
  // fill; book_side is bid for YES exposure and ask for NO exposure.
  // Selling an UP/YES holding therefore yields NO+ask; selling DOWN/NO
  // yields YES+bid. Legacy action/side is used only when modern fields
  // are absent.
  if(['yes','no'].includes(f.outcome_side)&&['bid','ask'].includes(f.book_side))
   return f.outcome_side!==expectedExposure||f.book_side!==expectedBookSide;
  if(f.action==='sell'&&['yes','no'].includes(f.side))
   return f.side!==entryOutcome;
  if(f.action==='sell'&&['yes','no'].includes(f.outcome_side))
   return f.outcome_side!==expectedExposure;
  return true;
 });
 if(wrongDirection)return {status:'EXIT_FILL_DIRECTION_MISMATCH'};
 if(filled<=0)return {status:'EXIT_ORDER_RECONCILED',ticker:pending.ticker,orderId:order.order_id,clientOrderId:pending.clientOrderId,filled:0,remaining:pending.qty,averageExitCents:null,exitFeesCents:0,realizedPnlCents:0};
 const proceedsCents=fills.reduce((sum,f)=>sum+fillQuantity(f)*fillPrice(f)*100,0);
 const exitFeesCents=fills.reduce((sum,f)=>sum+num(f.fee_cost??f.fee_cost_dollars)*100,0);
 if(!Number.isFinite(proceedsCents)||!Number.isFinite(exitFeesCents)||exitFeesCents<0)return {status:'EXIT_FILL_ACCOUNTING_INVALID'};
 const realizedPnlCents=proceedsCents-pending.entryCents*filled-exitFeesCents;
 return {status:'EXIT_ORDER_RECONCILED',ticker:pending.ticker,orderId:order.order_id,clientOrderId:pending.clientOrderId,filled,remaining:Math.max(0,pending.qty-filled),
  averageExitCents:proceedsCents/filled,exitFeesCents,realizedPnlCents};
}

export async function runManualPositionProtection({repo,client,quoteFor,now=Date.now()}){
 const session=await repo.acquire(),state=session.state,persist=session.persist;
 try{
  if(await repo.stopped()||!state.enabled||state.protectionOnly!==true){
   state.enabled=false;state.stopped=true;await persist(state);return {status:'PROTECTION_OFF'};
  }
  const snapshot=await (client.positionSnapshot?client.positionSnapshot({includeTickers:state.manualProtectionPending?[state.manualProtectionPending.ticker]:[]}):client.snapshot());
  if(!snapshot?.complete||!fresh(snapshot.at,Date.now()))return {status:'WAITING_FOR_FRESH_KALSHI_ACCOUNT'};
  if(state.manualProtectionPending){
   const verified=verifyManualProtectionPending(state.manualProtectionPending,snapshot);
   if(verified.status!=='EXIT_ORDER_RECONCILED')return {...verified,ticker:state.manualProtectionPending.ticker};
   state.manualProtectionHistory??=[];
   state.manualProtectionHistory.push({...state.manualProtectionPending,...verified,verifiedAt:Date.now()});
   state.manualProtectionHistory=state.manualProtectionHistory.slice(-100);
   state.manualProtectionPending=null;
   await persist(state);
   if(verified.remaining>1e-7)return {status:'PARTIAL_EXIT_RECONCILED',ticker:verified.ticker,filled:verified.filled,remaining:verified.remaining};
  }
  const positions=deriveManualPositions(snapshot,Date.now());
  state.manualProtectionPeaks??={};
  if(!positions.length){state.manualProtectionPeaks={};await persist(state);return {status:'NO_OPEN_KALSHI_POSITIONS',openPositions:0};}
  for(const p of positions){
   if(snapshot.orders.some(order=>order.ticker===p.ticker&&order.status==='resting'))return {status:'WAITING_FOR_EXISTING_RESTING_ORDER',ticker:p.ticker};
   const quote=await quoteFor(p.ticker);
   const bid=quote?.[p.side+'Bid'];
   if(!quote||quote.ticker!==p.ticker||!fresh(quote.at,Date.now())||!Number.isFinite(quote.expiresAt)||quote.expiresAt<=Date.now()||
      !Number.isFinite(bid)||bid<=0||bid>=100)return {status:'WAITING_FOR_FRESH_EXECUTABLE_BID',ticker:p.ticker};
   const peak=Math.max(state.manualProtectionPeaks[p.ticker]||p.entryCents,bid);
   state.manualProtectionPeaks[p.ticker]=peak;await persist(state);
   const reason=exitAction({entryCents:p.entryCents,bidCents:bid,peakCents:peak,
    profitPct:state.limits.profitPct,stopPct:state.limits.stopPct,
    trailPct:state.limits.trailPct,trailActivationPct:state.limits.trailActivationPct});
   if(!reason)continue;
   const id=randomUUID();
   const exchangeIndex=Number.isSafeInteger(p.exchangeIndex)?p.exchangeIndex:quote.exchangeIndex;
   if(!Number.isSafeInteger(exchangeIndex)||exchangeIndex<0)throw Error('MANUAL_POSITION_EXCHANGE_INDEX_UNAVAILABLE');
   const order=makeOrder({ticker:p.ticker,side:p.side,action:'sell',qty:p.qty,priceCents:Math.max(1,Math.min(99,Math.floor(bid))),id,exchangeIndex,subaccount:p.subaccount});
   state.manualProtectionPending={clientOrderId:id,ticker:p.ticker,side:p.side,qty:p.qty,entryCents:p.entryCents,
    bidCents:bid,reason,at:Date.now(),status:'SUBMITTING'};
   await persist(state);
   if(await repo.stopped())return {status:'STOPPED_BEFORE_EXIT_SUBMISSION',ticker:p.ticker};
   try{
    const result=await client.create(order);
    state.manualProtectionPending.orderId=result.order?.order_id||result.order_id;
    state.manualProtectionPending.status='SUBMITTED';
    await persist(state);
   }catch{
    state.manualProtectionPending.status='SUBMISSION_OUTCOME_UNKNOWN';await persist(state);
    return {status:'EXIT_SUBMISSION_UNKNOWN_RECONCILE_REQUIRED',ticker:p.ticker,reason};
   }
   return {status:'MANUAL_EXIT_SUBMITTED',ticker:p.ticker,reason,entryCents:p.entryCents,bidCents:bid,quantity:p.qty};
  }
  return {status:'MONITORING_MANUAL_KALSHI_POSITIONS',openPositions:positions.length,positions:positions.map(p=>({ticker:p.ticker,side:p.side,qty:p.qty,entryCents:p.entryCents}))};
 }finally{await session.release();}
}
