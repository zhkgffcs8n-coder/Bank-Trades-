import {getStore} from '@netlify/blobs';
import {member,json,errorResponse,fail} from './lib/access.mjs';
import {validProScalperCall} from '../../src/pro-scalper-results.mjs';

const db=()=>getStore({name:'bank-trades-pro-scalper-history',consistency:'strong'});
function sameOrigin(req){
 const origin=req.headers.get('origin');if(!origin)return;
 let expected;try{expected=new URL(req.url).origin}catch{fail(400,'Invalid request URL')}
 if(origin!==expected)fail(403,'Cross-site request blocked');
}
export default async function(req){
 try{
  if(!['GET','POST'].includes(req.method))fail(405,'Method not allowed');
  const user=await member(),store=db(),prefix='users/'+user.id+'/';
  if(req.method==='GET'){
   const records=[];
   for await(const page of store.list({prefix,paginate:true})){
    for(const blob of page.blobs){
     const row=await store.get(blob.key,{type:'json'});
     if(row)records.push(row);
    }
   }
   records.sort((a,b)=>Number(b.at)-Number(a.at));
   return json({records,complete:true});
  }
  sameOrigin(req);
  const raw=await req.text();if(raw.length>4000)fail(413,'Record too large');
  let body;try{body=JSON.parse(raw)}catch{fail(400,'Invalid JSON')}
  const row={asset:body?.asset,ticker:body?.ticker,side:body?.side,
   entry:Number(body?.entry),at:body?.at,expiresAt:body?.expiresAt};
  if(!validProScalperCall(row)||Date.now()-row.at>86400000)fail(400,'Invalid Pro Scalper call');
  const key=prefix+row.ticker;
  const existing=await store.get(key,{type:'json'});
  if(!existing)await store.setJSON(key,{...row,result:'PENDING',source:'OFFICIAL PRO SCALPER',recordedAt:Date.now()},{onlyIfNew:true});
  const saved=existing||await store.get(key,{type:'json'});
  if(saved?.result==='PENDING')await store.setJSON('pending/'+String(row.expiresAt).padStart(13,'0')+'/'+user.id+'/'+row.ticker,{historyKey:key,ticker:row.ticker,expiresAt:row.expiresAt},{onlyIfNew:true});
  return json({saved:true,existing:!!existing},existing?200:201);
 }catch(error){return errorResponse(error)}
}
