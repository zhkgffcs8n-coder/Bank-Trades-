import {getStore} from '@netlify/blobs';
import {verifiedFinalizedBinaryOutcome,SETTLEMENT_VERIFICATION} from '../../src/official-settlement.mjs';
import {settleProScalperCall} from '../../src/pro-scalper-results.mjs';

const db=()=>getStore({name:'bank-trades-pro-scalper-history',consistency:'strong'});
const base='https://api.elections.kalshi.com/trade-api/v2';
async function readMarket(ticker){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),4500);
 try{
  const response=await fetch(base+'/markets/'+encodeURIComponent(ticker),{signal:controller.signal,headers:{Accept:'application/json'}});
  if(!response.ok)return null;
  return (await response.json())?.market??null;
 }finally{clearTimeout(timer)}
}
export default async function(){
 const store=db(),now=Date.now(),pending=[];
 for await(const page of store.list({prefix:'users/',paginate:true})){
  for(const blob of page.blobs){
   if(pending.length>=120)break;
   const row=await store.get(blob.key,{type:'json'});
   if(row?.result==='PENDING'&&Number(row.expiresAt)<=now-30000)pending.push({key:blob.key,row});
  }
  if(pending.length>=120)break;
 }
 const byTicker=new Map();
 for(const item of pending)if(!byTicker.has(item.row.ticker))byTicker.set(item.row.ticker,[]);
 for(const [ticker,items] of byTicker){
  const market=await readMarket(ticker).catch(()=>null);
  const outcome=verifiedFinalizedBinaryOutcome(market,ticker);
  if(!outcome)continue;
  for(const item of pending.filter(x=>x.row.ticker===ticker)){
   const settled=settleProScalperCall(item.row,outcome,now);
   if(settled)await store.setJSON(item.key,{...settled,verification:SETTLEMENT_VERIFICATION});
  }
 }
 return new Response(null,{status:204});
}
export const config={schedule:'* * * * *'};
