import test from 'node:test';
import assert from 'node:assert/strict';
import {createPredatorHeartbeat} from '../netlify/functions/predator-heartbeat.mjs';

const secret='test-only-heartbeat-secret-with-more-than-32-characters';
const now=Date.now();
const health={mode:'ALWAYS_ON_WORKER',at:now,startedAt:now-1000,ordersAuthorized:false,feeds:{coinbase:true}};
function request({method='POST',token=secret,body=health}={}){
 return new Request('https://example.netlify.app/.netlify/functions/predator-heartbeat',{
  method,headers:{authorization:token===null?'':('Bearer '+token),'content-type':'application/json'},
  body:method==='POST'?JSON.stringify(body):undefined
 });
}
test('rejects unauthenticated heartbeat writes',async()=>{
 const handler=createPredatorHeartbeat({getSecret:()=>secret});
 const response=await handler(request({token:'wrong-secret'}));
 assert.equal(response.status,401);
});
test('writes fresh authenticated worker health to the shared dashboard store',async()=>{
 let saved=null;
 const handler=createPredatorHeartbeat({getSecret:()=>secret,now:()=>now,
  storeFactory:()=>({setJSON:async(key,value)=>{saved={key,value};}})});
 const response=await handler(request());
 assert.equal(response.status,202);
 assert.equal(saved.key,'predator-v13/health');
 assert.equal(saved.value.ordersAuthorized,false);
 assert.equal(saved.value.receivedAt,now);
});
test('rejects stale or order-authorized worker payloads',async()=>{
 const handler=createPredatorHeartbeat({getSecret:()=>secret,now:()=>now});
 const stale=await handler(request({body:{...health,at:now-60000}}));
 const armed=await handler(request({body:{...health,ordersAuthorized:true}}));
 assert.equal(stale.status,422);
 assert.equal(armed.status,422);
});
test('requires a configured high-entropy shared secret',async()=>{
 const handler=createPredatorHeartbeat({getSecret:()=> 'short'});
 const response=await handler(request());
 assert.equal(response.status,503);
});
