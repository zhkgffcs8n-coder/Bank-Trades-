import {randomUUID} from 'node:crypto';
import {makeOrder,exitAction} from './live-execution.mjs';

const num=(v)=>{const n=Number(v);return Number.isFinite(n)?n:NaN;};
const tickerOf=x=>x?.ticker||x?.market_ticker;
const quantityOf=x=>num(x?.position_fp??x?.position);
const fillQuantity=f=>num(f?.count_fp??f?.count);
const fillPrice=f=>num(f.side==='yes'?f.yes_price_dollars:f.side==='no'?f.no_price_dollars:NaN);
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
  const side=f.side,action=f.action,qty=fillQuantity(f),price=fillPrice(f),fee=num(f.fee_cost??f.fee_cost_dollars),at=fillTime(f);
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
   const sign=(f.side==='yes'?1:-1)*(f.action==='buy'?1:-1),delta=sign*q;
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

export function evaluateManualPositionGuidance({position,bidCents,peakCents,limits,signals=[],now=Date.now()}){
 const base=exitAction({entryCents:position.entryCents,bidCents,peakCents,
  profitPct:limits.profitPct,stopPct:limits.stopPct,trailPct:limits.trailPct,trailActivationPct:limits.trailActivationPct});
 const side=position.side.toUpperCase(),opposite=position.side==='up'?'DOWN':'UP';
 const recent=signals.filter(s=>s?.ticker===position.ticker&&Number.isFinite(s.at)&&now>=s.at&&now-s.at<=10000);
 const supportive=recent.some(s=>s.stage==='entry'&&s.action==='BUY '+side&&Number(s.score)>=70);
 const opposing=recent.some(s=>(s.stage==='entry'&&s.action==='BUY '+opposite&&Number(s.score)>=70)||(s.stage==='exit'&&(s.action==='SELL FAST '+side||s.action==='TAKE PROFIT '+side)));
 if(base==='TAKE_PROFIT')return {action:'SELL '+side,reason:base,evidence:'PROFIT_TARGET_REACHED'};
 if(base==='STOP_LOSS')return {action:'SELL '+side,reason:base,evidence:'HARD_STOP_LOSS'};
 if(opposing)return {action:'SELL '+side,reason:base||'OPPOSITE_PRO_SCALPER_SIGNAL',evidence:'FRESH_OPPOSITE_SIGNAL'};
 if(base==='TRAILING_EXIT'&&supportive)return {action:'HOLD '+side,reason:'TRAILING_EXIT_DEFERRED',evidence:'FRESH_PRO_SCALPER_CONFIRMATION'};
 if(base==='TRAILING_EXIT')return {action:'SELL '+side,reason:base,evidence:'TRAILING_PROFIT_PROTECTION'};
 return {action:'HOLD '+side,reason:null,evidence:supportive?'FRESH_PRO_SCALPER_CONFIRMATION':'NO_EXIT_TRIGGER'};
}

function verifyPending(pending,snapshot){
 const order=snapshot.orders.find(o=>o.client_order_id===pending.clientOrderId||o.order_id===pending.orderId);
 if(!order)return {status:'EXIT_ORDER_NOT_YET_VISIBLE'};
 if(order.ticker!==pending.ticker||!['executed','canceled'].includes(order.status))return {status:'EXIT_ORDER_NOT_TERMINAL'};
 const fills=snapshot.fills.filter(f=>f.order_id===order.order_id);
 const filled=fills.reduce((sum,f)=>sum+fillQuantity(f),0);
 const reported=num(order.fill_count_fp??order.fill_count);
 if(!Number.isFinite(reported)||Math.abs(filled-reported)>1e-7||filled>pending.qty+1e-7)return {status:'EXIT_FILL_RECONCILIATION_PENDING'};
 if(fills.some(f=>f.action!=='sell'||f.side!==(pending.side==='up'?'yes':'no')))return {status:'EXIT_FILL_DIRECTION_MISMATCH'};
 return {status:'EXIT_ORDER_RECONCILED',ticker:pending.ticker,orderId:order.order_id,filled,remaining:Math.max(0,pending.qty-filled)};
}

export async function runManualPositionProtection({repo,client,quoteFor,now=Date.now()}){
 const session=await repo.acquire(),state=session.state,persist=session.persist;
 try{
  if(await repo.stopped()||!state.enabled||state.protectionOnly!==true){
   state.enabled=false;state.stopped=true;await persist(state);return {status:'PROTECTION_OFF'};
  }
  const snapshot=await client.snapshot();
  if(!snapshot?.complete||!fresh(snapshot.at,Date.now()))return {status:'WAITING_FOR_FRESH_KALSHI_ACCOUNT'};
  if(state.manualProtectionPending){
   const verified=verifyPending(state.manualProtectionPending,snapshot);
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
   const guidance=evaluateManualPositionGuidance({position:p,bidCents:bid,peakCents:peak,limits:state.limits,signals:Object.values(state.scalperEvents||{}),now:Date.now()});
   const reason=guidance.action.startsWith('SELL ')?guidance.reason:null;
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
