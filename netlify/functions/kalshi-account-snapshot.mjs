// Owner-only reads use the same encrypted credentials and paginated transport as execution.
import {owner,json,errorResponse,fail} from './lib/access.mjs';
import {runtime} from './lib/live-runtime.mjs';

function livePositionBasis(snapshot){
 const fillsByTicker=new Map();
 for(const fill of snapshot.fills||[]){
  const ticker=fill.ticker||fill.market_ticker;
  if(!ticker)continue;
  const list=fillsByTicker.get(ticker)||[];list.push(fill);fillsByTicker.set(ticker,list);
 }
 return (snapshot.positions||[]).filter(p=>Number(p.position_fp??p.position)!==0).map(p=>{
  const ticker=p.ticker,raw=Number(p.position_fp??p.position),side=raw>0?'UP':'DOWN',quantity=Math.abs(raw);
  const fills=(fillsByTicker.get(ticker)||[]).slice().sort((a,b)=>Date.parse(a.created_time)-Date.parse(b.created_time));
  const lots=[];let complete=fills.length>0;
  for(const f of fills){
   const action=String(f.action||'').toLowerCase(),fillSide=String(f.side||'').toLowerCase();
   const qty=Number(f.count_fp??f.count),yes=Number(f.yes_price_dollars),fee=Number(f.fee_cost);
   const at=Date.parse(f.created_time);
   if(!['buy','sell'].includes(action)||!['yes','no'].includes(fillSide)||
      f.yes_price_dollars==null||f.fee_cost==null||!(qty>0&&Number.isFinite(qty))||
      !(yes>=0&&yes<=1&&Number.isFinite(yes))||!(fee>=0&&Number.isFinite(fee))||!Number.isFinite(at)){
    complete=false;continue;
   }
   const sign=(fillSide==='yes'?1:-1)*(action==='buy'?1:-1);
   const price=fillSide==='yes'?yes:1-yes;
   let remaining=qty;
   while(remaining>1e-8&&lots.length&&Math.sign(lots[0].sign)!==sign){
    const lot=lots[0],matched=Math.min(remaining,lot.quantity);
    lot.quantity-=matched;remaining-=matched;
    if(lot.quantity<=1e-8)lots.shift();
   }
   if(remaining>1e-8)lots.push({sign,quantity:remaining,price,feePerContract:fee/qty});
  }
  const signedLots=lots.reduce((sum,l)=>sum+l.sign*l.quantity,0);
  const matches=Math.abs(signedLots-raw)<=Math.max(.02,quantity*.002);
  const openLots=lots.filter(l=>Math.sign(l.sign)===Math.sign(raw));
  const openQty=openLots.reduce((sum,l)=>sum+l.quantity,0);
  const entryCost=openLots.reduce((sum,l)=>sum+l.quantity*l.price,0);
  const entryFees=openLots.reduce((sum,l)=>sum+l.quantity*l.feePerContract,0);
  const verified=complete&&matches&&Math.abs(openQty-quantity)<=Math.max(.02,quantity*.002);
  return {ticker,side,quantity,averageFillPrice:verified?entryCost/openQty:null,
   entryFees:verified?entryFees:null,entryVerified:verified,matchedFillCount:fills.length};
 });
}

export function createAccountSnapshot({getOwner=owner,getRuntime=runtime}={}){return async req=>{
 try{
  if(req.method!=='GET')fail(405,'Method not allowed');
  const user=await getOwner(),live=await getRuntime(user.id),client=await live.client();
  const snapshot=await client.snapshot();
  return json({connected:true,readOnly:true,liveOrdersEnabled:false,checkedAt:snapshot.at,balance:snapshot.balanceCents,
   positions:snapshot.positions.map(p=>({ticker:p.ticker,quantity:p.position_fp??p.position,
    realizedPnlDollars:p.realized_pnl_dollars??null,feesPaidDollars:p.fees_paid_dollars??null,
    marketExposureDollars:p.market_exposure_dollars??null})),
   livePositions:livePositionBasis(snapshot),
   positionsReturned:snapshot.positions.length,ordersReturned:snapshot.orders.length,
   fillsReturned:snapshot.fills.length,positionsHaveMore:false,ordersHaveMore:false,reconciled:false,
   note:'Open position entry basis is shown only when the complete fill ledger reconciles to the exchange position. Unrealized P/L is estimated from a fresh executable bid; sell fills must be reconciled before realized P/L is confirmed.'});
 }catch(e){return errorResponse(e)}
};}
export default createAccountSnapshot();
