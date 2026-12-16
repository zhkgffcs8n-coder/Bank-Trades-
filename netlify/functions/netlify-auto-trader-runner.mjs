import {traderStore,createNetlifyTrader} from './lib/netlify-auto-trader.mjs';
export default async()=>{
 const db=traderStore(),owner=await db.get('runner-owner',{type:'json'});
 if(!owner?.userId){await db.setJSON('scheduler-heartbeat',{at:Date.now(),platform:'NETLIFY',status:'IDLE_NO_OWNER'});return new Response(null,{status:204});}
 try{
  const trader=await createNetlifyTrader(owner.userId);
  const result=await trader.tick();
  await db.setJSON('scheduler-heartbeat',{at:Date.now(),platform:'NETLIFY',ownerId:owner.userId,
   status:result.status||'UNKNOWN',reason:result.reason||null,latencyMs:result.latencyMs??null});
  return new Response(null,{status:204});
 }catch(error){
  await db.setJSON('scheduler-heartbeat',{at:Date.now(),platform:'NETLIFY',ownerId:owner.userId,
   status:'FAILED',reason:/^[A-Z0-9_:.-]{2,80}$/.test(error.message||'')?error.message:'SCHEDULER_FAILED'});
  return new Response(null,{status:503});
 }
};
export const config={schedule:'* * * * *'};
