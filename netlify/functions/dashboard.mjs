import {readFile} from 'node:fs/promises';
import {member,errorResponse,isOwner} from './lib/access.mjs';
import {discordWebhook} from './lib/discord-scalper.mjs';
export default async(req)=>{
 try{
  if(!['GET','HEAD'].includes(req.method))return new Response(null,{status:405});
  const user=await member();
  const template = new URL(req.url).searchParams.get('venue') === 'polymarket' ? 'polymarket' : 'dashboard';
  const html=await readFile(process.cwd()+'/private/'+template+'.html','utf8');
  const relay=template==='dashboard'&&isOwner(user)&&discordWebhook(process.env.DISCORD_VIP_SCALPER_WEBHOOK_URL)
   ? '<script src="/discord-scalper.js"></script>' : '';
  const page=html.replace('<head>','<head><script>window.__BANK_TRADES_USER_ID__='+JSON.stringify(user.id).replace(/</g,'\\u003c')+';</script>'+relay);
  return new Response(req.method==='HEAD'?null:page,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
 }catch(e){
  if(e.status===401||e.status===403)return Response.redirect(new URL('/?membership=required',req.url),303);
  return errorResponse(e);
 }
};
