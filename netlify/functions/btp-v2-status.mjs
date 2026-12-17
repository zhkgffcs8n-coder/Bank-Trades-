// Read-only V2 account status and manual-close reconciliation.
import {getStore} from '@netlify/blobs';
import {owner,json,fail,errorResponse} from './lib/access.mjs';
import {openKalshiCredentials} from './lib/kalshi-credential-envelope.mjs';
import {kalshiClient} from './lib/kalshi-execution-client.mjs';
import {initialV2State,reconcileV2ManualCloses,classifyExchangeFlat} from '../../src/btp-v2-core.mjs';
const stateStore=()=>getStore({name:'bank-trades-v2-state',consistency:'strong'});
const credStore=()=>getStore({name:'bank-trades-v2-kalshi-credentials',consistency:'strong'});
export default async req=>{
 try{
  if(req.method!=='GET'&&req.method!=='POST')fail(405,'Method not allowed');
  const user=await owner();
  if(req.method==='POST'&&req.headers.get('origin')!==new URL(req.url).origin)fail(403,'Origin mismatch');
  const creds=await credStore().get('credentials/'+user.id,{type:'json'});
  if(!creds?.envelope)fail(409,'V2_KALSHI_CREDENTIALS_NOT_CONNECTED');
  if(creds.securityVersion!==2)fail(409,'V2_CREDENTIAL_ROTATION_REQUIRED');
  const credentials=openKalshiCredentials({userId:user.id,envelope:creds.envelope,secret:process.env.KALSHI_CREDENTIAL_ENCRYPTION_KEY});
  const client=kalshiClient(credentials,{allowWrites:false,allowCancellation:false});
  const snapshot=await client.positionSnapshot();
  const db=stateStore(),key='owner/'+user.id,prior=await db.getWithMetadata(key,{type:'json'});
  let state=prior?.data||initialV2State();
  const reconciled=reconcileV2ManualCloses(state,snapshot,Date.now());
  state=reconciled.state;
  const saved=await db.setJSON(key,state,prior?{onlyIfMatch:prior.etag}:{onlyIfNew:true});
  if(!saved.modified)fail(409,'V2_STATE_CHANGED_RETRY');
  const flat=classifyExchangeFlat(snapshot,Date.now());
  return json({ok:true,mode:state.mode,enabled:state.enabled,stopped:state.stopped,flat,positions:snapshot.positions,restingOrders:snapshot.orders.filter(o=>o.status==='resting'),manualClosesDetected:reconciled.closed,latestProScalperSignal:state.latestProScalperSignal||null,proScalperSignals:(state.proScalperSignals||[]).slice(-12).reverse(),checkedAt:snapshot.at,liveOrdersEnabled:false});
 }catch(e){return errorResponse(e)}
};
