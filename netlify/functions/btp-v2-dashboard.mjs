import {readFile} from 'node:fs/promises';
import {owner,errorResponse} from './lib/access.mjs';
export default async req=>{
 try{
  if(!['GET','HEAD'].includes(req.method))return new Response(null,{status:405});
  await owner();
  const html=await readFile(process.cwd()+'/private/btp-v2.html','utf8');
  return new Response(req.method==='HEAD'?null:html,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
 }catch(e){return errorResponse(e)}
};
