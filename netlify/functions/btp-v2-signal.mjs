// Authenticated Pro Scalper signal intake for the isolated V2 session.
// Signals are recorded for visibility and paper evaluation only; this endpoint cannot submit exchange orders.
import {getStore} from '@netlify/blobs';
import {owner,json,fail,errorResponse} from './lib/access.mjs';
const db=()=>getStore({name:'bank-trades-v2-state',consistency:'strong'});
const tickerPattern=/^KX(?:BTC|ETH|SOL|XRP|DOGE|BNB|HYPE|ZEC)15M-[A-Z0-9-]{1,48}$/;
const actions=new Set(['BUY UP','BUY DOWN','HOLD UP','HOLD DOWN','TAKE PROFIT UP','TAKE PROFIT DOWN','SELL FAST UP','SELL FAST DOWN','TIME EXIT UP','TIME EXIT DOWN','EXIT UP','EXIT DOWN','WAIT']);
export default async req=>{
 try{
  if(req.method!=='POST')fail(405,'Method not allowed');
  if(req.headers.get('origin')!==new URL(req.url).origin)fail(403,'Origin mismatch');
  if(!req.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail(415,'JSON required');
  const user=await owner(),body=await req.json(),now=Date.now();
  const {ticker,action,at,entryCents,asset,engine}=body||{};
  if(typeof ticker!=='string'||!tickerPattern.test(ticker)||!actions.has(action)||!Number.isFinite(at)||at>now||now-at>10000||
     !['BTC','ETH','SOL','XRP','DOGE','BNB','HYPE','ZEC'].includes(asset)||
     !['NOVA','VOLT','KITSUNE','PRO_SCALPER'].includes(engine)||
     (action.startsWith('BUY ')&&(!Number.isFinite(entryCents)||entryCents<=0||entryCents>=100)))
    fail(400,'INVALID_OR_STALE_PRO_SCALPER_SIGNAL');
  const store=db(),key='owner/'+user.id,record=await store.getWithMetadata(key,{type:'json'});
  if(!record?.data)fail(409,'V2_SESSION_NOT_INITIALIZED');
  const state=record.data;
  if(!state.enabled||state.stopped)return json({accepted:false,status:'V2_SESSION_STOPPED',liveOrdersEnabled:false});
  const signal={ticker,asset,engine,action,at,receivedAt:now,entryCents:Number.isFinite(entryCents)?entryCents:null,source:'existing-pro-scalper'};
  state.latestProScalperSignal=signal;
  state.proScalperSignals=Array.isArray(state.proScalperSignals)?state.proScalperSignals:[];
  const prior=state.proScalperSignals.at(-1);
  if(prior?.ticker===ticker&&prior?.engine===engine&&prior?.action===action&&prior?.at===at)
    return json({accepted:true,status:'DUPLICATE_SIGNAL',liveOrdersEnabled:false});
  state.proScalperSignals.push(signal);
  state.proScalperSignals=state.proScalperSignals.slice(-100);
  state.updatedAt=now;
  const saved=await store.setJSON(key,state,{onlyIfMatch:record.etag});
  if(!saved.modified)fail(409,'V2_STATE_CHANGED_RETRY');
  return json({accepted:true,status:'PRO_SCALPER_SIGNAL_RECORDED_PAPER_ONLY',signal,liveOrdersEnabled:false});
 }catch(e){return errorResponse(e)}
};
