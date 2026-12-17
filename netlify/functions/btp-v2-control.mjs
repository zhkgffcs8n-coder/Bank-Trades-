// V2 continuous-session control. This endpoint starts/stops the isolated PAPER scanner only.
import {getStore} from '@netlify/blobs';
import {owner,json,fail,errorResponse} from './lib/access.mjs';
import {openKalshiCredentials} from './lib/kalshi-credential-envelope.mjs';
import {kalshiClient} from './lib/kalshi-execution-client.mjs';
import {initialV2State,reconcileV2ManualCloses,startContinuousSession,stopContinuousSession} from '../../src/btp-v2-core.mjs';
const stateStore=()=>getStore({name:'bank-trades-v2-state',consistency:'strong'});
const credStore=()=>getStore({name:'bank-trades-v2-kalshi-credentials',consistency:'strong'});
export default async req=>{
 try{
  if(req.method!=='POST')fail(405,'Method not allowed');
  if(req.headers.get('origin')!==new URL(req.url).origin)fail(403,'Origin mismatch');
  if(!req.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail(415,'JSON required');
  const user=await owner(),body=await req.json();
  if(!['start','stop'].includes(body?.action))fail(400,'ACTION_MUST_BE_START_OR_STOP');
  const db=stateStore(),key='owner/'+user.id,prior=await db.getWithMetadata(key,{type:'json'});
  let state=prior?.data||initialV2State();
  if(body.action==='stop'){
   state=stopContinuousSession(state);
   const saved=await db.setJSON(key,state,prior?{onlyIfMatch:prior.etag}:{onlyIfNew:true});
   if(!saved.modified)fail(409,'V2_STATE_CHANGED_RETRY');
   return json({ok:true,enabled:false,stopped:true,mode:'paper',liveOrdersEnabled:false});
  }
  const creds=await credStore().get('credentials/'+user.id,{type:'json'});
  if(!creds?.envelope||creds.securityVersion!==2)fail(409,'V2_KALSHI_CREDENTIALS_NOT_CONNECTED');
  const credentials=openKalshiCredentials({userId:user.id,envelope:creds.envelope,secret:process.env.KALSHI_CREDENTIAL_ENCRYPTION_KEY});
  const client=kalshiClient(credentials,{allowWrites:false,allowCancellation:false});
  const snapshot=await client.positionSnapshot({includeTickers:state.positions.filter(p=>p.status==='open').map(p=>p.ticker)});
  if(snapshot.complete!==true||!Number.isFinite(snapshot.at)||Date.now()-snapshot.at>10000)fail(409,'FRESH_COMPLETE_KALSHI_SNAPSHOT_REQUIRED');
  const reconciled=reconcileV2ManualCloses(state,snapshot,Date.now());
  state=startContinuousSession(reconciled.state);
  state.mode='paper';
  const saved=await db.setJSON(key,state,prior?{onlyIfMatch:prior.etag}:{onlyIfNew:true});
  if(!saved.modified)fail(409,'V2_STATE_CHANGED_RETRY');
  return json({ok:true,enabled:true,stopped:false,mode:'paper',sessionStartedAt:state.sessionStartedAt,manualClosesDetected:reconciled.closed,exchangeSnapshotAt:snapshot.at,liveOrdersEnabled:false,message:'PAPER_SCANNER_STARTED_LIVE_EXECUTION_NOT_ENABLED'});
 }catch(e){return errorResponse(e)}
};
