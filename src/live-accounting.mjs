const dayOf=at=>new Date(at).toISOString().slice(0,10);
const numeric=(value,label)=>{if(value===null||value===undefined||value==='')throw Error('MISSING_'+label);const n=Number(value);if(!Number.isFinite(n)||n<0)throw Error('INVALID_'+label);return n;};
export function settlementFor(snapshot,ticker,qty,{manualExit=false}={}){
 const matches=(snapshot.settlements||[]).filter(x=>x.ticker===ticker);
 if(!matches.length)return null;
 if(matches.length!==1)throw Error('DUPLICATE_SETTLEMENT');const s=matches[0];
 const yes=numeric(s.yes_count_fp,'SETTLEMENT_YES'),no=numeric(s.no_count_fp,'SETTLEMENT_NO');
 if(Math.abs(yes-no-qty)>1e-7||!['yes','no'].includes(s.market_result)||!Number.isFinite(Date.parse(s.settled_time)))throw Object.assign(Error('SETTLEMENT_MISMATCH'),{
  settlementMismatch:{ticker,botQuantity:qty,exchangeQuantity:yes-no,
   invalidResult:!['yes','no'].includes(s.market_result),invalidTime:!Number.isFinite(Date.parse(s.settled_time))}
 });
 const revenue=numeric(s.revenue,'SETTLEMENT_REVENUE');
 // A verified flat manual exit is accounted for from its fills. Retain the exchange receipt.
 if(manualExit&&yes===no&&(yes===0||revenue===0))return s;
 const expectedRevenue=(s.market_result==='yes'?yes:no)*100;
 if(Math.abs(revenue-expectedRevenue)>1e-7)throw Object.assign(Error('SETTLEMENT_REVENUE_MISMATCH'),{
  settlementRevenueMismatch:{ticker,revenue,expectedRevenue,yes,no,result:s.market_result}
 });
 return s;
}
// Gains never replenish this conservative daily risk budget. Open cost is reserved in full.
function calculateAccount(state,snapshot,now,history){
 const today=dayOf(now),trades=new Map();let dailyLossCents=0;
 const unique=new Map();for(const f of snapshot.fills){const id=f.fill_id||f.trade_id;if(!id)throw Error('FILL_ID_MISSING');if(unique.has(id)&&JSON.stringify(unique.get(id))!==JSON.stringify(f))throw Error('CONFLICTING_FILL');unique.set(id,f);}
 for(const i of state.intents){
  if(i.status==='ABORTED')continue;
  if(i.status!=='RECONCILED')throw Error('UNRECONCILED_RISK');
  let t=trades.get(i.ticker);if(!t){t={ticker:i.ticker,side:i.side,qty:0,cost:0,bought:0,entryValue:0,entryAt:null,net:0,lastAt:0};trades.set(i.ticker,t);}
  if(i.manualExit===true)t.manualExit=true;
  if(t.side!==i.side)throw Error('UNEXPECTED_SIDE_CHANGE');
  const fs=[...unique.values()].filter(f=>f.order_id===i.orderId).sort((a,b)=>Date.parse(a.created_time)-Date.parse(b.created_time));
  for(const f of fs){
   if((f.ticker||f.market_ticker)!==i.ticker)throw Error('FILL_TICKER_MISMATCH');
   const qty=numeric(f.count_fp??f.count,'FILL_QUANTITY'),at=Date.parse(f.created_time);
   if(!qty||!Number.isFinite(at)||at>now)throw Error('INVALID_FILL_TIME_OR_QUANTITY');
   const yes=numeric(f.yes_price_dollars,'YES_FILL_PRICE');if(yes>1)throw Error('INVALID_FILL_PRICE');
   const cost=qty*(i.side==='up'?yes:1-yes)*100,fees=numeric(f.fee_cost,'FILL_FEES')*100;
   t.lastAt=Math.max(t.lastAt,at);
   if(i.action==='buy'){t.entryAt=t.entryAt===null?at:Math.min(t.entryAt,at);t.qty+=qty;t.cost+=cost+fees;t.bought+=qty;t.entryValue+=cost;}
   else{if(qty>t.qty+1e-7)throw Error('SELL_WITHOUT_FILL');const basis=t.cost*qty/t.qty,pnl=cost-fees-basis;t.net+=pnl;t.qty=Math.max(0,t.qty-qty);t.cost=Math.max(0,t.cost-basis);if(dayOf(at)===today)dailyLossCents+=Math.max(0,-pnl);}
  }
 }
 for(const t of trades.values()){
  // A fully exited trade has no remaining settlement exposure. Historical
  // settlement rows must not reopen or invalidate its closed-fill accounting.
  const settlement=t.qty>1e-7?settlementFor(snapshot,t.ticker,t.side==='up'?t.qty:-t.qty,{manualExit:t.manualExit}):null;
  if(settlement){const pnl=(t.manualExit&&Number(settlement.yes_count_fp)===0&&Number(settlement.no_count_fp)===0?0:Number(settlement.revenue))-t.cost-numeric(settlement.fee_cost,'SETTLEMENT_FEES')*100;t.net+=pnl;t.lastAt=Date.parse(settlement.settled_time);if(dayOf(t.lastAt)===today)dailyLossCents+=Math.max(0,-pnl);t.qty=0;t.cost=0;}
 }
 if(history)return [...trades.values()].filter(t=>t.bought>0).sort((a,b)=>b.lastAt-a.lastAt).slice(0,50)
  .map(t=>({ticker:t.ticker,side:t.side,entryPct:t.entryValue/t.bought,entryAt:t.entryAt,at:t.lastAt,
   result:t.qty>1e-7?'OPEN':t.net>1e-7?'WIN':t.net< -1e-7?'LOSS':'FLAT',netCents:t.qty>1e-7?null:t.net}));
 const open=[...trades.values()].filter(t=>t.qty>0).map(({ticker,side,qty,cost})=>({ticker,side,qty,cost,entryCents:cost/qty}));
 const openCostCents=open.reduce((sum,p)=>sum+p.cost,0);
 return {day:today,dailyLossCents:Math.max(0,Math.ceil(dailyLossCents-1e-7)),openCostCents:Math.max(0,Math.ceil(openCostCents-1e-7)),open};
}

export function accountRisk(state,snapshot,now=Date.now()){
 // A verified-flat recovery establishes an exchange-authoritative boundary:
 // archived bot intents remain available for audit/history, but cannot be
 // replayed as live exposure or re-validated against a stale settlement row.
 const recoveredFlat=Number.isFinite(state.riskArchiveCutoffAt);
 const intents=[...(recoveredFlat?[]:(state.archivedIntents||[])),...(state.intents||[])];
 const risk=calculateAccount({...state,intents},snapshot,now,false);
 // Keep the already-recorded daily loss budget conservative after archiving.
 if(recoveredFlat&&state.risk?.day===risk.day){
  const prior=Number(state.risk.dailyLossCents);
  if(Number.isFinite(prior)&&prior>=0)risk.dailyLossCents=Math.max(risk.dailyLossCents,prior);
 }
 return risk;
}
export function confirmedTradeHistory(state,now=Date.now()){
 const evidence=state.evidence;
 if(!evidence?.fills?.length)return [];
 const intents=[...(state.archivedIntents||[]),...state.intents].filter(intent=>intent.status==='RECONCILED');
 return calculateAccount({intents},evidence,now,true);
}
