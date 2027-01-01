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
   const entries=[];
   for await(const page of store.list({prefix,paginate:true})){
    for(const blob of page.blobs){
     const row=await store.get(blob.key,{type:'json'});
     if(row)entries.push({key:blob.key,row});
    }
   }
   entries.sort((a,b)=>Number(b.row.at)-Number(a.row.at));
   // User-requested clean restart: retain only the five most recent trades.
   const stale=entries.slice(5);
   for(const item of stale)await store.delete(item.key);
   return json({records:entries.slice(0,5).map(item=>item.row),complete:true,retained:Math.min(entries.length,5),pruned:stale.length});
  }
  sameOrigin(req);
  const raw=await req.text();if(raw.length>4000)fail(413,'Record too large');
  let body;try{body=JSON.parse(raw)}catch{fail(400,'Invalid JSON')}
  const row={asset:body?.asset,ticker:body?.ticker,side:body?.side,
   entry:Number(body?.entry),at:body?.at,expiresAt:body?.expiresAt??(Number(body?.at)+900000)};
  if(!validProScalperCall(row))fail(400,'Invalid Pro Scalper call');
  const key=prefix+row.ticker;
  const existing=await store.get(key,{type:'json'});
  if(body?.stage==='exit'){
   const exitBid=Number(body?.exitBid);
   if(!existing||existing.result!=='PENDING'||existing.asset!==row.asset||
      existing.side!==row.side||existing.entry!==row.entry||
      !Number.isFinite(exitBid)||exitBid<0||exitBid>100||
      !['TAKE PROFIT','SELL FAST','TIME EXIT','EXIT','EXIT · MOMENTUM REVERSED'].includes(body?.action))
    fail(409,'Exit does not match an open Pro Scalper history record');
   const result=exitBid>existing.entry?'WIN':exitBid<existing.entry?'LOSS':'LOSS';
   const settled={...existing,result,exitBid,exitAction:body.action,exitAt:Number.isSafeInteger(body.at)?body.at:Date.now(),
    exitSource:'PRO_SCALPER_EXECUTABLE_BID',verification:'EXECUTABLE_EXIT_PRICE_V1',recordedAt:Date.now()};
   await store.setJSON(key,settled);
   return json({saved:true,result,entry:existing.entry,exitBid});
  }
  if(body?.legacy===true){
   if(!['WIN','LOSS'].includes(body.result))fail(400,'Invalid legacy result');
   if(!existing)await store.setJSON(key,{...row,result:body.result,source:'LEGACY_BROWSER_HISTORY',
    verification:'LEGACY_CLIENT_RECORDED',recordedAt:Date.now()},{onlyIfNew:true});
   return json({saved:true,existing:!!existing},existing?200:201);
  }
  if(Date.now()-row.at>86400000)fail(400,'Invalid Pro Scalper call');
  if(!existing)await store.setJSON(key,{...row,result:'PENDING',source:'OFFICIAL PRO SCALPER',recordedAt:Date.now()},{onlyIfNew:true});
  const saved=existing||await store.get(key,{type:'json'});
  if(saved?.result==='PENDING')await store.setJSON('pending/'+String(row.expiresAt).padStart(13,'0')+'/'+user.id+'/'+row.ticker,{historyKey:key,ticker:row.ticker,expiresAt:row.expiresAt},{onlyIfNew:true});
  return json({saved:true,existing:!!existing},existing?200:201);
 }catch(error){return errorResponse(error)}
}
