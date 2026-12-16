import {timingSafeEqual} from 'node:crypto';
import {getStore} from '@netlify/blobs';

const HEALTH_KEY='predator-v13/health';
const MAX_BODY_BYTES=128*1024;

export function createPredatorHeartbeat({storeFactory=getStore,getSecret=()=>process.env.PREDATOR_NETLIFY_HEARTBEAT_SECRET,now=()=>Date.now()}={}){
 return async request=>{
  if(request.method!=='POST')return new Response(null,{status:405,headers:{allow:'POST'}});
  const secret=getSecret();
  if(typeof secret!=='string'||secret.length<32)return Response.json({error:'HEARTBEAT_SECRET_NOT_CONFIGURED'},{status:503});
  const authorization=request.headers.get('authorization')||'';
  const supplied=authorization.startsWith('Bearer ')?authorization.slice(7):'';
  const expectedBytes=Buffer.from(secret),suppliedBytes=Buffer.from(supplied);
  if(!supplied||suppliedBytes.length!==expectedBytes.length||!timingSafeEqual(suppliedBytes,expectedBytes))
   return Response.json({error:'UNAUTHORIZED'},{status:401});
  const declared=Number(request.headers.get('content-length')||0);
  if(declared>MAX_BODY_BYTES)return Response.json({error:'PAYLOAD_TOO_LARGE'},{status:413});
  let health;
  try{
   const raw=await request.text();
   if(Buffer.byteLength(raw,'utf8')>MAX_BODY_BYTES)return Response.json({error:'PAYLOAD_TOO_LARGE'},{status:413});
   health=JSON.parse(raw);
  }catch{return Response.json({error:'INVALID_JSON'},{status:400});}
  const at=Number(health?.at),current=now();
  if(!health||typeof health!=='object'||Array.isArray(health)||!Number.isFinite(at)||
    current-at>45000||at-current>10000||health.mode!=='ALWAYS_ON_WORKER'||health.ordersAuthorized!==false)
   return Response.json({error:'INVALID_OR_STALE_WORKER_HEALTH'},{status:422});
  try{
   const store=storeFactory({name:'bank-trades-market-history',consistency:'strong'});
   await store.setJSON(HEALTH_KEY,{...health,receivedAt:current});
   return Response.json({ok:true,receivedAt:current},{status:202,headers:{'cache-control':'no-store'}});
  }catch{
   return Response.json({error:'HEARTBEAT_STORE_UNAVAILABLE'},{status:503});
  }
 };
}

export default createPredatorHeartbeat();
