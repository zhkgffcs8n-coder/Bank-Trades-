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
 const store=db(),now=Date.now(),listed=await store.list({prefix:'pending/',limit:1000});
 const due=listed.blobs.filter(blob=>{
  const match=blob.key.match(/^pending\/(\d{13})\//);
  return match&&Number(match[1])<=now-30000;
 }).slice(0,120);
 const byTicker=new Map();
 for(const blob of due){
  const item=await store.get(blob.key,{type:'json'});
  if(item?.ticker&&item?.historyKey){
   if(!byTicker.has(item.ticker))byTicker.set(item.ticker,[]);
   byTicker.get(item.ticker).push({blob,item});
  }else await store.delete(blob.key);
 }
 for(const [ticker,items] of byTicker){
  const market=await readMarket(ticker).catch(()=>null);
  const outcome=verifiedFinalizedBinaryOutcome(market,ticker);
  if(!outcome)continue;
  for(const {blob,item} of items){
   const row=await store.get(item.historyKey,{type:'json'});
   const settled=settleProScalperCall(row,outcome,now);
   if(settled){
    await store.setJSON(item.historyKey,{...settled,verification:SETTLEMENT_VERIFICATION});
    await store.delete(blob.key);
   }
  }
 }
 return new Response(null,{status:204});
}
export const config={schedule:'* * * * *'};
