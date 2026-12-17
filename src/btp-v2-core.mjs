// BANK TRADES PRO V2: isolated execution state primitives.
// This module deliberately contains no order-submission capability.
export const V2_LIMITS=Object.freeze({orderCents:100,dailyCents:500,lossCents:300,maxPositions:1,exposureCents:500});
export function initialV2State(){return {schema:1,enabled:false,stopped:true,mode:'paper',limits:{...V2_LIMITS},positions:[],intents:[],createdAt:Date.now(),updatedAt:Date.now()};}
export function classifyExchangeFlat(snapshot,now=Date.now()){
 if(!snapshot||snapshot.complete!==true||!Number.isFinite(snapshot.at)||now-snapshot.at<0||now-snapshot.at>10000)return {verified:false,flat:false,reason:'FRESH_COMPLETE_SNAPSHOT_REQUIRED'};
 if(!Array.isArray(snapshot.positions)||!Array.isArray(snapshot.orders))return {verified:false,flat:false,reason:'POSITIONS_AND_ORDERS_REQUIRED'};
 const openPositions=snapshot.positions.filter(p=>Math.abs(Number(p.position_fp??p.position))>1e-7);
 const restingOrders=snapshot.orders.filter(o=>o.status==='resting');
 if(openPositions.length||restingOrders.length)return {verified:true,flat:false,reason:'EXCHANGE_EXPOSURE_PRESENT',openPositions:openPositions.map(p=>({ticker:p.ticker,quantity:Number(p.position_fp??p.position)})),restingOrders:restingOrders.map(o=>({ticker:o.ticker,orderId:o.order_id}))};
 return {verified:true,flat:true,reason:'KALSHI_FLAT_CONFIRMED',openPositions:[],restingOrders:[]};
}
export function assertV2CanStart({state,snapshot,now=Date.now()}){
 if(!state||state.schema!==1||state.enabled!==false||state.stopped!==true)throw Error('V2_NOT_STOPPED');
 const flat=classifyExchangeFlat(snapshot,now);
 if(!flat.verified||!flat.flat)throw Error(flat.reason);
 return true;
}

/**
 * Reconcile user/manual exits from the authoritative Kalshi account snapshot.
 * A complete fresh snapshot with zero exchange quantity for a locally tracked
 * ticker and no resting order is sufficient to mark that ticker flat. We do
 * not fabricate exit price, fill, P&L, or exchange timestamps.
 */
export function reconcileV2ManualCloses(state,snapshot,now=Date.now()){
 if(!state||state.schema!==1||!Array.isArray(state.positions))throw Error('V2_STATE_INVALID');
 if(!snapshot||snapshot.complete!==true||!Number.isFinite(snapshot.at)||now-snapshot.at<0||now-snapshot.at>10000)throw Error('FRESH_COMPLETE_SNAPSHOT_REQUIRED');
 if(!Array.isArray(snapshot.positions)||!Array.isArray(snapshot.orders))throw Error('POSITIONS_AND_ORDERS_REQUIRED');
 const next=structuredClone(state);
 next.manualClosures=Array.isArray(next.manualClosures)?next.manualClosures:[];
 const exchangeByTicker=new Map();
 for(const p of snapshot.positions){
  if(typeof p.ticker!=='string'||!p.ticker)throw Error('EXCHANGE_POSITION_TICKER_MISSING');
  const qty=Number(p.position_fp??p.position);
  if(!Number.isFinite(qty))throw Error('EXCHANGE_POSITION_QUANTITY_INVALID');
  exchangeByTicker.set(p.ticker,(exchangeByTicker.get(p.ticker)||0)+qty);
 }
 const restingTickers=new Set(snapshot.orders.filter(o=>o.status==='resting').map(o=>o.ticker).filter(Boolean));
 const closed=[];
 for(const p of next.positions){
  if(p.status!=='open')continue;
  if(typeof p.ticker!=='string'||!p.ticker)throw Error('LOCAL_POSITION_TICKER_MISSING');
  const exchangeQty=exchangeByTicker.get(p.ticker)||0;
  if(Math.abs(exchangeQty)>1e-7||restingTickers.has(p.ticker))continue;
  const closure={ticker:p.ticker,closedAt:snapshot.at,detectedAt:now,source:'KALSHI_ACCOUNT_SNAPSHOT',verifiedFlat:true,exitPriceCents:null,realizedPnlCents:null};
  p.status='closed';p.closedAt=snapshot.at;p.closeReason='MANUAL_OR_EXTERNAL_EXIT_CONFIRMED';p.closeVerification='KALSHI_ACCOUNT_SNAPSHOT';
  next.manualClosures.push(closure);closed.push(closure);
 }
 next.updatedAt=now;
 return {state:next,closed};
}
