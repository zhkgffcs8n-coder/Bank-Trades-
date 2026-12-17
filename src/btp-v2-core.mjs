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
