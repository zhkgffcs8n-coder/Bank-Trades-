import {owner,json,errorResponse,fail} from './lib/access.mjs';
import {createNetlifyTrader} from './lib/netlify-auto-trader.mjs';
import {reconcile,validateLimits,emergencyStop} from '../../src/live-execution.mjs';
import {accountRisk} from '../../src/live-accounting.mjs';

const CAPS={orderCents:100,dailyCents:500,lossCents:300,maxPositions:1};
function capped(limits){return {...limits,unlimitedBudgets:false,...Object.fromEntries(Object.entries(CAPS).map(([k,v])=>[k,Math.min(limits[k]??v,v)]))};}
export default async req=>{try{
 const user=await owner(),trader=await createNetlifyTrader(user.id),{repo,db}=trader;
 if(req.method==='GET'){
  const {state,lock}=await repo.read(),heartbeat=await db.get('heartbeat/'+user.id,{type:'json'}),schedulerHeartbeat=await db.get('scheduler-heartbeat',{type:'json'});
  return json({platform:'NETLIFY',enabled:state.enabled===true&&state.manualArmVersion===1&&!await repo.stopped(),
   stopped:await repo.stopped(),busy:!!lock,limits:capped(state.limits||CAPS),risk:state.risk||null,
   lastReconciledAt:state.lastReconciledAt||null,heartbeat:heartbeat?{...heartbeat,result:heartbeat}:null,schedulerHeartbeat,engine:'NETLIFY_NATIVE_V1',
   canArm:true,failures:[],entryMode:state.entryMode||'balanced',manualStartAvailable:true,liveOrdersRequireAuthenticatedKalshi:true});
 }
 if(req.method!=='POST')fail(405,'Method not allowed');
 if(req.headers.get('origin')!==new URL(req.url).origin)fail(403,'Origin mismatch');
 if(!req.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail(415,'JSON required');
 const body=await req.json();
 if(body.action==='scalper-event')return json(await trader.accept(body.signal));
 if(body.action==='tick')return json(await trader.tick());
 const action=body.action==='force-start'?'start':body.action;
 if(!['start','stop','emergency-stop','configure','reconcile'].includes(action))fail(400,'Invalid action');
 if(action==='start'&&!['START_REAL_MONEY_WITH_LIMITS','FORCE_START_REAL_MONEY_WITH_LIMITS'].includes(body.confirmation))
  return json({enabled:false,error:'EXPLICIT_LIVE_CONFIRMATION_REQUIRED'},409);
 if(action==='stop'||action==='emergency-stop')await repo.stop();
 const startFence=action==='start'?await repo.fence():null;
 const session=await repo.acquire();
 try{
  const state=session.state;
  if(action==='configure'){
   if(state.enabled||!await repo.stopped())fail(409,'Stop before changing limits');
   const requested=body.limits||{};const limits=capped({...state.limits,...requested});
   validateLimits(limits);state.limits=limits;
   if(body.entryMode!==undefined){if(!['easy','balanced','extreme'].includes(body.entryMode))fail(400,'Invalid entry mode');state.entryMode=body.entryMode;}
   await session.persist(state);return json({ok:true,limits:state.limits,entryMode:state.entryMode||'balanced'});
  }
  if(action==='reconcile'){
   const exchange=await trader.client(false),snapshot=await exchange.snapshot();
   reconcile(state,snapshot);state.risk=accountRisk(state,snapshot);state.lastReconciledAt=Date.now();
   await session.persist(state);return json({reconciled:true,risk:state.risk,checkedAt:state.lastReconciledAt});
  }
  if(action==='start'){
   // Require a fresh, complete authenticated production snapshot before arming.
   const exchange=await trader.client(false),snapshot=await exchange.snapshot();
   reconcile(state,snapshot);
   state.risk=accountRisk(state,snapshot);
   state.lastReconciledAt=Date.now();
   const limits=capped(state.limits||CAPS);validateLimits(limits);state.limits=limits;
   await repo.startFence(startFence);
   state.manualArmVersion=1;state.scalperArmedAt=Date.now();state.scalperEvents={};
   state.enabled=true;state.stopped=false;state.failure=null;
   await session.persist(state);
   await db.setJSON('runner-owner',{userId:user.id,configuredAt:Date.now(),platform:'NETLIFY'});
   await trader.heartbeat({status:'ARMED_WAITING',reason:'WAITING_FOR_FRESH_PRO_SCALPER_SIGNAL'});
   return json({ok:true,enabled:true,status:'ARMED_WAITING',platform:'NETLIFY',limits:state.limits,risk:state.risk});
  }
  state.enabled=false;state.stopped=true;state.scalperEvents={};await session.persist(state);
  if(!state.intents?.length)return json({ok:true,stopped:true,cancelled:true,positionsClosed:false});
  const exchange=await trader.client(true);
  const result=await emergencyStop({state,client:exchange,persist:session.persist});
  await trader.heartbeat({status:'STOPPED',cancelled:result.cancelled===true});
  return json({ok:true,...result});
 }finally{await session.release();}
}catch(e){return errorResponse(e)}};
