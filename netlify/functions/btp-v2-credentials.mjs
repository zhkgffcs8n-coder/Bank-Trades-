// V2-only encrypted Kalshi credentials. Read-only verification; no order execution.
import {getStore} from '@netlify/blobs';
import {createPrivateKey,createHash} from 'node:crypto';
import {owner,json,fail,errorResponse} from './lib/access.mjs';
import {sealKalshiCredentials,openKalshiCredentials} from './lib/kalshi-credential-envelope.mjs';
import {verifyKalshi} from './kalshi-credentials.mjs';
const db=()=>getStore({name:'bank-trades-v2-kalshi-credentials',consistency:'strong'});
const key=user=>'credentials/'+user.id;
const validSecret=()=>/^[a-fA-F0-9]{64}$/.test(process.env.KALSHI_CREDENTIAL_ENCRYPTION_KEY||'');
export default async req=>{
 try{
  const user=await owner(),store=db();
  if(req.method==='GET'){
   const record=await store.get(key(user),{type:'json'});
   if(!record)return json({connected:false,credentialsStored:false,storageReady:validSecret(),liveOrdersEnabled:false});
   if(!validSecret())return json({connected:false,credentialsStored:true,storageReady:false,liveOrdersEnabled:false,reason:'V2_ENCRYPTION_SECRET_UNAVAILABLE'});
   const c=openKalshiCredentials({userId:user.id,envelope:record.envelope,secret:process.env.KALSHI_CREDENTIAL_ENCRYPTION_KEY});
   const result=await verifyKalshi(c.keyId,c.privateKeyPem);
   return json({connected:result.ok,credentialsStored:true,storageReady:true,liveOrdersEnabled:false,checkedAt:Date.now(),exchangeCode:result.exchangeCode??null,reason:result.ok?'V2_KALSHI_READ_ONLY_VERIFIED':'KALSHI_HTTP_'+result.status});
  }
  if(req.method!=='POST')fail(405,'Method not allowed');
  if(req.headers.get('origin')!==new URL(req.url).origin)fail(403,'Origin mismatch');
  if(!req.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail(415,'JSON required');
  const body=await req.json();
  if(!validSecret())fail(503,'V2_ENCRYPTION_SECRET_UNAVAILABLE');
  if(typeof body?.keyId!=='string'||typeof body?.privateKeyPem!=='string')fail(400,'KEY_ID_AND_PRIVATE_KEY_REQUIRED');
  let parsed;try{parsed=createPrivateKey(body.privateKeyPem)}catch{fail(400,'INVALID_PRIVATE_KEY')}
  if(!['rsa','ed25519'].includes(parsed.asymmetricKeyType))fail(400,'UNSUPPORTED_KEY_TYPE');
  if(parsed.asymmetricKeyType==='rsa'&&(parsed.asymmetricKeyDetails?.modulusLength||0)<2048)fail(400,'RSA_KEY_TOO_SMALL');
  const fingerprint=createHash('sha256').update(body.keyId).digest('hex');
  const prior=await store.get(key(user),{type:'json'});
  if(prior?.fingerprint===fingerprint)fail(409,'V2_KEY_ALREADY_SAVED');
  const verified=await verifyKalshi(body.keyId,body.privateKeyPem);
  if(!verified.ok)fail(422,'KALSHI_AUTH_FAILED_HTTP_'+verified.status+(verified.exchangeCode?'_'+verified.exchangeCode:''));
  const envelope=sealKalshiCredentials({userId:user.id,keyId:body.keyId,privateKeyPem:body.privateKeyPem,secret:process.env.KALSHI_CREDENTIAL_ENCRYPTION_KEY});
  await store.setJSON(key(user),{envelope,fingerprint,securityVersion:2,updatedAt:Date.now()});
  return json({ok:true,connected:true,credentialsStored:true,liveOrdersEnabled:false,checkedAt:Date.now()});
 }catch(e){return errorResponse(e)}
};
