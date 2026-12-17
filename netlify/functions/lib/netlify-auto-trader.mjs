import {getStore} from '@netlify/blobs';
import {admin} from '@netlify/identity';
import {openKalshiCredentials} from './kalshi-credential-envelope.mjs';
import {kalshiClient} from './kalshi-execution-client.mjs';
import {liveRepository} from './live-state.mjs';
import {parseLiveQuote} from './live-runtime.mjs';
import {runLiveCycle} from '../../../src/live-cycle.mjs';
import {validateLimits,reconcile} from '../../../src/live-execution.mjs';

export const NETLIFY_TRADER_STORE = 'bank-trades-netlify-auto-trader-v1';
export const traderStore = () => getStore({name:NETLIFY_TRADER_STORE,consistency:'strong'});
const clean = value => typeof value === 'string' && /^[A-Z0-9_:.-]{2,80}$/.test(value) ? value : 'EXECUTION_FAILED';

export async function createNetlifyTrader(userId) {
  const user = await admin.getUser(userId);
  if (!user?.confirmedAt || !user.roles?.includes('owner')) throw Error('OWNER_ACCESS_REQUIRED');
  const db = traderStore();
  const repo = liveRepository(db,userId);
  async function client(allowWrites=false) {
    const saved = await getStore({name:'bank-trades-kalshi-credentials',consistency:'strong'}).get('credentials/'+userId,{type:'json'});
    if (!saved?.envelope) throw Error('KALSHI_CREDENTIALS_NOT_CONNECTED');
    if (saved.securityVersion !== 2) throw Error('CREDENTIAL_ROTATION_REQUIRED');
    const secret = process.env.KALSHI_CREDENTIAL_ENCRYPTION_KEY;
    if (!/^[a-fA-F0-9]{64}$/.test(secret || '')) throw Error('CREDENTIAL_ENCRYPTION_NOT_CONFIGURED');
    const credentials = openKalshiCredentials({userId,envelope:saved.envelope,secret});
    return kalshiClient(credentials,{environment:'production',allowWrites,allowCancellation:true});
  }
  async function heartbeat(result) {
    const value={at:Date.now(),ownerId:userId,platform:'NETLIFY',status:result.status||'UNKNOWN',
      reason:result.reason||null,latencyMs:Number.isFinite(result.latencyMs)?result.latencyMs:null};
    await db.setJSON('heartbeat/'+userId,value);
    await db.setJSON('latest',{...value,updatedAt:Date.now()});
    return result;
  }
  async function tick() {
    const started=Date.now();
    const record=await repo.read();
    let state=record.state||{};
    // Background recovery: once Kalshi confirms a complete, fresh flat account
    // with no resting orders, archive only settlement-mismatched bot history.
    // This lets a manual exchange close clear the stale blocker without a UI click.
    if((state.intents||[]).length){
      try{
        const readClient=await client(false);
        const snapshot=await readClient.snapshot({includeTickers:[...new Set(state.intents.map(i=>i.ticker).filter(Boolean))]});
        const trial=structuredClone(state);
        try{reconcile(trial,snapshot);}
        catch(error){
          const fresh=snapshot?.complete&&Number.isFinite(snapshot.at)&&Date.now()-snapshot.at>=0&&Date.now()-snapshot.at<=10000;
          const flat=fresh&&Array.isArray(snapshot.positions)&&snapshot.positions.every(p=>Math.abs(Number(p.position_fp??p.position))<=1e-7)&&
            Array.isArray(snapshot.orders)&&snapshot.orders.every(o=>o.status!=='resting');
          if(!flat||!['SETTLEMENT_REVENUE_MISMATCH','SETTLEMENT_MISMATCH'].includes(error.message))throw error;
          const session=await repo.acquire();
          try{
            const live=session.state;
            const same=JSON.stringify((live.intents||[]).map(i=>i.id).sort())===JSON.stringify((state.intents||[]).map(i=>i.id).sort());
            if(same){
              const prior=Array.isArray(live.intents)?live.intents:[];
              live.archivedIntents=[...(live.archivedIntents||[]),...prior];
              live.evidence=structuredClone({orders:snapshot.orders.filter(o=>['executed','canceled'].includes(o.status)),fills:snapshot.fills||[],settlements:snapshot.settlements||[]});
              live.intents=[];
              live.risk={day:new Date().toISOString().slice(0,10),dailyLossCents:live.risk?.dailyLossCents??0,openCostCents:0,open:[]};
              live.lastReconciledAt=snapshot.at;
              live.riskArchiveCutoffAt=snapshot.at;
              await session.persist(live);
              state=live;
            }
          }finally{await session.release();}
        }
      }catch{}
    }
    const armed=state.manualArmVersion===1&&state.enabled===true&&!await repo.stopped();
    if (!armed && !(state.intents||[]).length) return heartbeat({status:'STOPPED'});
    let exchange;
    try { exchange=await client(true); }
    catch(error) { return heartbeat({status:armed?'ARMED_WAITING':'STOPPED',reason:clean(error.message),latencyMs:Date.now()-started}); }
    const result=await runLiveCycle({repo,client:exchange,canTrade:s=>s.manualArmVersion===1&&s.enabled===true,
      championMode:true,waitForDependencies:true,signalStatus:()=> 'NETLIFY_PRO_SCALPER_EVENT',
      signals:async s=>{
        const now=Date.now();
        // The event must have been fresh when accepted by the authenticated
        // endpoint. Account reconciliation happens before this callback, so
        // re-anchor the execution freshness clock here while retaining the
        // original Pro Scalper timestamp for audit and duplicate protection.
        const events=Object.values(s.scalperEvents||{}).filter(e=>
          Number.isFinite(e.receivedAt)&&now>=e.receivedAt&&now-e.receivedAt<=30000&&
          Number.isFinite(e.at)&&e.at<=e.receivedAt&&e.receivedAt-e.at<=10000);
        // Keep the original Pro Scalper timestamp intact until a fresh market
        // quote and account snapshot are ready. The execution clock is stamped
        // at the actual submission attempt in runLiveCycle.
        return events.filter(e=>e.stage==='entry'&&['BUY UP','BUY DOWN'].includes(e.action)||
          e.stage==='exit'&&['HOLD','TAKE PROFIT','SELL FAST','TIME EXIT','EXIT'].some(a=>e.action.startsWith(a)));
      },
      quoteFor:async ticker=>{
        const at=Date.now(),response=await exchange.request('GET','/trade-api/v2/markets/'+encodeURIComponent(ticker));
        return parseLiveQuote(response.market,ticker,at,Date.now());
      }});
    return heartbeat({...result,latencyMs:Date.now()-started});
  }
  async function accept(signal) {
    const now=Date.now();
    const {ticker,side,stage,action,entry,exitBid,at}=signal||{};
    if(typeof ticker!=='string'||!/^KX(?:BTC|ETH|SOL|XRP|DOGE|BNB|HYPE|ZEC)15M-[A-Z0-9-]{1,48}$/.test(ticker)||
      !['up','down'].includes(side)||!Number.isFinite(at)||at>now||now-at>10000||
      !(Number.isFinite(entry)&&entry>0&&entry<100)||
      !(stage==='entry'&&action==='BUY'||
        stage==='exit'&&['HOLD','TAKE PROFIT','SELL FAST','TIME EXIT','EXIT'].includes(action)))
      return {status:'REJECTED_INVALID_OR_STALE_SIGNAL'};
    const session=await repo.acquire();
    try {
      const state=session.state;
      if(!state.enabled||state.manualArmVersion!==1||await repo.stopped()||at<(state.scalperArmedAt||0))
        return {status:'LIVE_OFF_OR_SIGNAL_BEFORE_START'};
      state.scalperEvents??={};
      const key=stage+':'+ticker;
      const previous=state.scalperEvents[key];
      const normalized=stage==='entry'?'BUY '+side.toUpperCase():action+' '+side.toUpperCase();
      // A browser retry of the exact same fresh event must re-run the cycle
      // after a transient Kalshi 429; returning DUPLICATE here would strand
      // the already-persisted signal without another execution attempt.
      const exactRetry=previous?.at===at&&previous?.ticker===ticker&&previous?.action===normalized;
      if(!exactRetry){
        if(previous?.at>=at||previous?.ticker===ticker&&previous?.action===normalized&&at-previous.at<900)
          return {status:'DUPLICATE_OR_OLDER_SIGNAL'};
        state.scalperEvents[key]={ticker,side,stage,action:normalized,entryReference:entry,exitBid,at,receivedAt:now,source:'pro-scalper'};
        await session.persist(state);
      }
    } finally { await session.release(); }
    return tick();
  }
  return {db,repo,client,tick,accept,heartbeat};
}
