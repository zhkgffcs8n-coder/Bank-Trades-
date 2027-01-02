(()=>{'use strict';
const box=document.createElement('section');box.className='card';box.id='btcLockDesk';box.innerHTML='<h2>🔐 BTC 15-MIN · LOCK & FLIP RADAR</h2><div id="btcLockState" class="notice" role="status" aria-live="polite">Collecting independent candle evidence…</div><p id="btcLockFacts" class="premium-foot">A lock candidate is not a confirmed win. Actual settlement determines the result.</p><p class="premium-foot">Uses completed Coinbase spot candles plus Kalshi quote agreement. No fixed 93% accuracy claim; not the TradingView proprietary script. Paper research only.</p>';
const scalper=document.createElement('section');
scalper.className='card';
scalper.id='btcProScalper';
scalper.style.cssText='box-sizing:border-box;margin:12px 0;padding:clamp(18px,2.5vw,32px);border:2px solid #60a5fa;border-radius:16px;background:#0b1728;color:#f8fafc;overflow-wrap:anywhere';
scalper.innerHTML='<h2 style="margin:0 0 18px;font-size:clamp(20px,2vw,30px)">⚡ BTC 15-MIN PRO SCALPER</h2><div role="status" aria-live="polite"><strong data-action style="display:flex;align-items:center;gap:10px;padding:12px;border:2px solid currentColor;border-radius:14px;font-size:clamp(20px,2.7vw,40px);line-height:1.12"><span data-icon aria-hidden="true" style="display:inline-block;flex:none"></span><span data-label></span></strong><p data-detail style="font-size:16px;line-height:1.55"></p></div><p class="premium-foot">Research signals only. Entry uses the ask and exit uses the bid. Quote changes exclude fees.</p>';
const scalpPrices=document.createElement('div');
scalpPrices.className='bt-scalp-prices';
scalpPrices.innerHTML='<div data-price-entry><span>BUY IN · ASK</span><strong data-entry-percent>—%</strong></div><div data-price-cash><span data-cash-label>CASH OUT · WAIT</span><strong data-cash-percent></strong></div>';
scalper.querySelector('[data-action]').after(scalpPrices);

const entryPercent=scalpPrices.querySelector('[data-entry-percent]');
const cashPercent=scalpPrices.querySelector('[data-cash-percent]');
const cashLabel=scalpPrices.querySelector('[data-cash-label]');
function paintScalpPrices(position,exit){
  const active=position&&Number.isFinite(position.entry);
  entryPercent.textContent=active?position.entry.toFixed(1)+'%':'—%';
  const cash=exit?position.exitBid:undefined;
  cashPercent.textContent=active&&Number.isFinite(cash)?cash.toFixed(1)+'%':'';
  cashLabel.textContent=cash!=null?'CASH OUT · EXIT CALL':'CASH OUT · WAIT';
  scalpPrices.dataset.side=active?position.side:'';
  scalpPrices.dataset.closed=String(cash!=null);
}
const researchReadouts=document.createElement('div');
const officialCallTracker=document.createElement('details');
officialCallTracker.className='bt-command-research';
officialCallTracker.open=true; // Keep wins/losses visible without requiring the user to expand the panel.
officialCallTracker.style.cssText='margin:14px 0;padding:12px;border:1px solid #36536f;border-radius:12px;background:#081525;color:#f8fafc';
const officialCallSummary=document.createElement('summary');
officialCallSummary.style.cssText='cursor:pointer;font-weight:800;color:#dbeafe';
const officialCallPanel=document.createElement('div');
officialCallPanel.style.cssText='padding-top:12px';
officialCallTracker.append(officialCallSummary,officialCallPanel);
scalpPrices.after(officialCallTracker);
let officialCalls=[];
let officialHistoryReady=false,officialHistoryBusy=false;
officialCallPanel.style.cssText='padding-top:12px;height:320px;max-height:320px;overflow-y:scroll;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;touch-action:pan-y;scrollbar-width:thin'
function paintOfficialCalls(){
 const settled=officialCalls.filter(x=>x.result==='WIN'||x.result==='LOSS');
 const wins=settled.filter(x=>x.result==='WIN').length,losses=settled.length-wins;
 officialCallSummary.textContent='WIN / LOSS · '+wins+' W / '+losses+' L · '+settled.length+' TOTAL';
 officialCallPanel.replaceChildren();
 for(const row of settled){
  const line=document.createElement('div');
  const color=row.result==='WIN'?'#22c55e':'#f87171';
  line.style.cssText='display:flex;align-items:center;justify-content:space-between;gap:12px;margin:6px 0;padding:10px 12px;border:1px solid '+color+'66;border-left:4px solid '+color+';border-radius:9px;background:#0c1b2e';
  const call=document.createElement('strong');call.style.color='#e5edf8';
  call.textContent=row.asset+' · '+row.side.toUpperCase();
  const result=document.createElement('strong');result.style.color=color;result.textContent=row.result;
  line.append(call,result);officialCallPanel.append(line);
 }
 if(!settled.length){
  const empty=document.createElement('p');empty.className='premium-foot';
  empty.textContent=officialHistoryReady?'No settled Pro Scalper rounds yet.':'Loading saved results…';
  officialCallPanel.append(empty);
 }
}
async function migrateLegacyOfficialCalls(){
 let saved=[];
 try{const parsed=JSON.parse(localStorage.getItem('bt:official-pro-scalper-call-history:v1')||'[]');if(Array.isArray(parsed))saved=parsed}catch{}
 for(const row of saved){
  if(!row||!['WIN','LOSS'].includes(row.result)||!['BTC','ETH','SOL','XRP','DOGE','BNB','HYPE','ZEC'].includes(row.asset)||
     typeof row.ticker!=='string'||!['up','down'].includes(row.side)||!Number.isFinite(row.entry)||!Number.isSafeInteger(row.at))continue;
  try{
   await fetch('/.netlify/functions/pro-scalper-history',{method:'POST',credentials:'same-origin',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({legacy:true,asset:row.asset,ticker:row.ticker,
     side:row.side,entry:row.entry,at:row.at,expiresAt:Number.isSafeInteger(row.expiresAt)?row.expiresAt:row.at+900000,result:row.result}),
    signal:AbortSignal.timeout(6000)});
  }catch{}
 }
}
async function refreshOfficialCalls(){
 if(officialHistoryBusy)return;
 officialHistoryBusy=true;
 try{
  const response=await fetch('/.netlify/functions/pro-scalper-history',{cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw Error('History unavailable');
  const data=await response.json();
  if(!Array.isArray(data.records))throw Error('Invalid history response');
  officialCalls=data.records.filter(x=>x&&['WIN','LOSS','PENDING'].includes(x.result)&&
   typeof x.ticker==='string'&&['up','down'].includes(x.side)).sort((a,b)=>Number(b.at)-Number(a.at));
  officialHistoryReady=true;
  paintOfficialCalls();
 }catch{
  officialCallPanel.replaceChildren();
  const empty=document.createElement('p');empty.className='premium-foot';
  empty.textContent='Saved results temporarily unavailable · retrying';
  officialCallPanel.append(empty);
 }finally{officialHistoryBusy=false}
}
async function saveOfficialCall(d){
 if(!d||!['entry','exit'].includes(d.stage)||!['BTC','ETH','SOL','XRP','DOGE','BNB','HYPE','ZEC'].includes(d.asset)||
    typeof d.ticker!=='string'||!['up','down'].includes(d.side)||!Number.isFinite(d.entry))return;
 const body={asset:d.asset,ticker:d.ticker,side:d.side,entry:d.entry,
  at:d.stage==='exit'?(Number.isSafeInteger(d.exitAt)?d.exitAt:Date.now()):(Number.isSafeInteger(d.entryAt)?d.entryAt:Date.now()),
  expiresAt:Number.isSafeInteger(d.expiresAt)?d.expiresAt:Date.now()+900000};
 if(d.stage==='exit'){
  if(!Number.isFinite(d.exitBid)||!['TAKE PROFIT','SELL FAST','TIME EXIT','EXIT · MOMENTUM REVERSED'].includes(d.exit))return;
  body.stage='exit';body.action=d.exit;body.exitBid=d.exitBid;
 }
 try{
  await fetch('/.netlify/functions/pro-scalper-history',{method:'POST',credentials:'same-origin',
   headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
 }catch{}
 void refreshOfficialCalls();
}
window.addEventListener('banktrades:scalper-voice',({detail})=>{if(detail?.stage==='entry'||detail?.stage==='exit')void saveOfficialCall(detail)});
paintOfficialCalls();
void migrateLegacyOfficialCalls().then(refreshOfficialCalls);
setInterval(()=>{if(!document.hidden)void refreshOfficialCalls()},30000);
const v8Readouts=document.createElement('div');
const v8Radar=document.createElement('p');
v8Radar.className='premium-foot';
box.append(v8Radar);
const v8Scoreboard=document.createElement('p');
v8Scoreboard.className='premium-foot';
v8Scoreboard.textContent='V8 server scoreboard · Loading';
const legacyResearch=document.createElement('details');
legacyResearch.className='bt-command-research';
const legacyTitle=document.createElement('summary');
legacyTitle.textContent='V5–V7 research details';
legacyResearch.append(legacyTitle,researchReadouts);
const predatorSlot=document.createElement('div');
scalper.append(v8Readouts,predatorSlot,v8Scoreboard,legacyResearch);
 // Replace the three visible A/B/C bot panels with the live one-second chart.
 // The engines continue running in the background; only their UI readouts are hidden.
 const proChartPanel=document.getElementById('proScalperOneSecondChart');
 // Hide the internal A/B/C engine readouts while keeping all three engines running.
 // The official Pro Scalper call at the top is rendered separately and remains untouched.
 v8Readouts.hidden=true;
 v8Readouts.setAttribute('aria-hidden','true');
 v8Readouts.style.setProperty('display','none','important');
 v8Scoreboard.hidden=true;
 v8Scoreboard.setAttribute('aria-hidden','true');
 v8Scoreboard.style.setProperty('display','none','important');
 if(proChartPanel){
  proChartPanel.classList.remove('card');
  proChartPanel.style.cssText='box-sizing:border-box;margin:14px 0 8px;padding:14px;border:1px solid #294765;border-radius:14px;background:#081525;color:#f8fafc;width:100%';
  scalper.insertBefore(proChartPanel,predatorSlot);
 }
const superTracker=document.createElement('details');
superTracker.className='bt-command-research';
const trackerTitle=document.createElement('summary');
const trackerBody=document.createElement('div');
superTracker.append(trackerTitle,trackerBody);
v8Scoreboard.before(superTracker);
const researchDetails=document.createElement('details');
researchDetails.className='bt-command-research';
researchDetails.style.cssText='margin-top:10px';
const researchSummary=document.createElement('summary');
researchSummary.textContent='Research diagnostics · optional';
researchDetails.append(researchSummary);
researchDetails.append(predatorSlot,superTracker,v8Scoreboard,legacyResearch);
scalper.append(researchDetails);
let trackerRequest=null, trackerAudit=null;
const trackerPrice=price=>Number.isFinite(price)?(price*100).toFixed(1)+'%':'—';
const trackerNet=net=>Number.isFinite(net)?(net*100).toFixed(1)+'¢':'—';
function paintSuperTracker(){
 const coin=selectedCoin;
 const ticker=sharedV8.find(row=>row.asset===coin)?.ticker;
 trackerTitle.textContent=coin+' · V15 SUPER TRACKER';
 trackerBody.replaceChildren();
 if(!ticker||trackerAudit?.ticker!==ticker){
  trackerBody.textContent=ticker?'Waiting for this round’s research audit':'Waiting for a matching 15-minute contract';
  return;
 }
 const audit=trackerAudit;
 for(const [name,engine] of Object.entries(audit.engines)){
  for(const [side,row] of Object.entries(engine.sides)){
   const fill=engine.fill?.side===side?engine.fill:null;
   const line=document.createElement('p');
   const signal=row.firstSignal;
   const best=row.bestExecutable??row.firstExecutable;
   const move=row.firstFivePointMoveAt;
   const bid=fill&&!fill.closedAt?currentScalpBid(coin,fill,Date.now()):null;
   line.className='premium-foot';
   line.textContent=name+' '+side+' · First signal '+trackerPrice(signal?.ask)+
    ' · Best executable ask '+trackerPrice(best?.ask)+' · Paper fill '+trackerPrice(fill?.ask)+
    ' · Live exit bid '+trackerPrice(bid)+' · Observed max net '+trackerNet(row.maximumObserved?.net)+
    ' · Realized '+trackerNet(fill?.closedAt?fill.net:null)+
    (signal&&move?' · Alert to +5pt bid '+((move-signal.at)/1000).toFixed(1)+'s':'')+
    (!fill&&row.latestReasons?.length?' · No fill: '+[...new Set(row.latestReasons)].join(', ').replaceAll('_',' ').toLowerCase():'');
   trackerBody.append(line);
  }
 }
}
async function refreshSuperTracker(){
 if(document.hidden)return;
 const coin=selectedCoin;
 const ticker=sharedV8.find(row=>row.asset===coin)?.ticker;
 if(trackerRequest?.coin===coin)return;
 const pendingTickers=new Set(scalperEngines.map(name=>hunterPositions.get(coin+'/'+name))
  .filter(position=>position&&!position.closedAt&&position.ticker!==ticker).map(position=>position.ticker));
 if(!ticker&&!pendingTickers.size)return;
 const request={coin};
 trackerRequest=request;
 try{
  const read=async id=>{
   const response=await fetch('/.netlify/functions/scalp-hunter-report?ticker='+encodeURIComponent(id),
    {cache:'no-store',signal:AbortSignal.timeout(6000)});
   if(!response.ok)throw Error('Tracker unavailable');
   return response.json();
  };
  const [current,...previous]=await Promise.all([ticker?read(ticker).catch(()=>null):null,...[...pendingTickers].map(id=>read(id).catch(()=>null))]);
  for(const report of [...previous,current]){
   if(!report||report.ticker!==ticker&&!pendingTickers.has(report.ticker))continue;
   for(const name of scalperEngines)
    rememberHunterPosition(coin,name,report.positions?.[name]??(name==='B'?report.voltPosition:null),report.ticker,Date.now());
  }
  if(selectedCoin===coin)paintV8();
  const audit=current?.audit;
  if(trackerRequest===request&&selectedCoin===coin&&audit?.ticker===ticker){
   trackerAudit=audit;
   paintSuperTracker();
  }
 }catch{
  if(trackerRequest===request&&selectedCoin===coin&&trackerAudit?.ticker!==ticker)
   trackerBody.textContent='Waiting for the selected round’s tracker feed';
 }finally{
  if(trackerRequest===request)trackerRequest=null;
 }
}
const predatorServerStatus=document.createElement('p');
predatorServerStatus.className='premium-foot';
predatorServerStatus.textContent='OMEGA PREDATOR · Waiting for server research';
v8Scoreboard.after(predatorServerStatus);
let predatorReportBusy=false;
async function refreshPredatorReport(){
 if(predatorReportBusy||document.hidden||selectedCoin!=='BTC')return;
 predatorReportBusy=true;
 try{
  const response=await fetch('/.netlify/functions/predator-report?mode=worker',{signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw Error('Predator report unavailable');
  const report=await response.json();
  const burst=report.fallback;
  const fallback=burst?.fresh?' · Scheduled research '+String(burst.stage).replaceAll('_',' ').toLowerCase()+
   ' · '+burst.samples+' samples in last burst':'';
  predatorServerStatus.textContent='BTC PREDATOR · Persistent worker heartbeat unavailable'+fallback;
  const worker=report.worker;
  if(worker?.version===15||worker?.version===16){
   const stats=worker.strategyVersion===18?worker.voltV18:worker.version===16?worker.voltV16:worker.voltV15;
   const position=worker.latest?.position;
   const watch=worker.latest?.watch;
   predatorServerStatus.textContent='V'+(worker.strategyVersion??worker.version)+' BTC PREDATOR · VOLT B · '+
    (worker.fresh?'Worker heartbeat current':'Worker heartbeat stale'+fallback);
   if(worker.fresh&&position){
    const modeledNet=position.net-(position.version===16?.01:0);
    const age=Date.now()-worker.latest.decisionAt;
    const settled=position.reason==='OFFICIAL_SETTLEMENT';
    const action=position.closedAt?(settled?'SETTLED ':modeledNet>0?'TAKE PROFIT ':'SELL FAST '):
     worker.latest.decisionAt-position.at<15000?'BUY ':'HOLD ';
    predatorServerStatus.textContent+=' · '+action+position.side+' · PAPER · Entry '+
     (position.ask*100).toFixed(1)+'%';
    if(settled&&Number.isFinite(position.payout)){
     predatorServerStatus.textContent+=' · Settlement '+(position.payout*100).toFixed(1)+'%';
    }else if(!settled&&Number.isFinite(position.bid)&&Number.isFinite(position.net)&&
       (position.closedAt||age<=20000&&worker.latest.quoteFresh)){
     predatorServerStatus.textContent+=' · '+(position.closedAt?'Exit ':'Last executable bid ')+
      (position.bid*100).toFixed(1)+'% · modeled net '+(modeledNet*100).toFixed(1)+'¢';
    }else if(!position.closedAt)predatorServerStatus.textContent+=' · Waiting for fresh exit bid';
    if(position.closedAt&&Number.isFinite(modeledNet))predatorServerStatus.textContent+=
     ' · CLOSED · NET '+(modeledNet>1e-9?'PROFIT ':modeledNet< -1e-9?'LOSS ':'BREAK EVEN ')+trackerNet(modeledNet);
    if(Number.isFinite(position.warningMs))predatorServerStatus.textContent+=' · Watch lead '+
     (position.warningMs/1000).toFixed(2)+'s';
   }else if(worker.fresh&&watch&&Date.now()-watch.at<=10000){
    predatorServerStatus.textContent+=' · WATCH '+watch.side;
   }
   const timing=worker.latest;
   if(worker.fresh&&worker.strategyVersion===18&&timing){
    const elapsed=Math.max(0,Date.now()-timing.decisionAt);
    const age=Number.isFinite(timing.quoteAgeMs)?timing.quoteAgeMs+elapsed:null;
    predatorServerStatus.textContent+=' · Quote '+(age===null?'unavailable':age+'ms old')+
     ' · Feed '+(timing.kalshiEventAgeMs??'unavailable')+
     ' · Compute '+timing.computeUs+'µs · Decision age '+elapsed+'ms'+
     (timing.quoteFresh&&age!==null&&age<=1500?' · Fresh book':' · Executability unconfirmed');
   }
   if(worker.fresh)for(const probe of timing?.earlyResearch??[]){
    const best=probe.horizons.filter(row=>row.qualified).sort((a,b)=>b.rank-a.rank)[0];
    predatorServerStatus.textContent+=' · V17 WATCH '+probe.side+' '+trackerPrice(probe.ask)+
     (best?' · '+best.seconds+'s modeled net '+trackerNet(best.net)+' ('+best.samples+' prior probes)':' · collecting prior-round evidence');
   }
   if(stats)predatorServerStatus.textContent+=' · '+stats.wins+'W/'+stats.losses+'L · modeled net $'+stats.net.toFixed(2);
  }
 }catch{predatorServerStatus.textContent='OMEGA PREDATOR · Server report unavailable'}
 finally{predatorReportBusy=false}
}
let v8ReportBusy=false;
async function refreshV8Scoreboard(){
 if(v8ReportBusy||document.hidden)return;
 v8ReportBusy=true;
 try{
  const response=await fetch('/.netlify/functions/scalper-v8-report',{signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw Error('V8 report unavailable');
  const report=await response.json();
  v8Scoreboard.textContent='V8 settlement shadow · '+report.engines.B.sampleSize+' scored rounds · '+['A','B','C'].map(name=>{
   const row=report.engines[name];
   return name+' '+row.wins+'W/'+row.losses+'L · '+(row.trades??row.wins+row.losses)+' trades · '+
    (row.skips??row.sampleSize-row.wins-row.losses)+' skips';
  }).join(' · ')+(report.scope==='COMPLETE'?'':' · Partial archive');
 }catch{
  v8Scoreboard.textContent='V8 server scoreboard · Unavailable';
 }finally{
  v8ReportBusy=false;
 }
}
let sharedV8=[];
const engineBadges=new Map();
const scalperBooks=new Map();
const hunterPositions=new Map();
const scalperEngines=['A','B','C'];
const paperPositionCache='bt:scalper:confirmed-paper';
const voltPositionCache='bt:volt:confirmed-paper';
try{
 const saved=JSON.parse(localStorage.getItem(voltPositionCache)||'[]');
 for(const [coin,position] of saved)rememberHunterPosition(coin,'B',position,position?.ticker,Date.now(),false);
 const cached=JSON.parse(localStorage.getItem(paperPositionCache)||'[]');
 for(const [coin,name,position] of cached)
  if(scalperEngines.includes(name))rememberHunterPosition(coin,name,position,position?.ticker,Date.now(),false);
}catch{}

function rememberHunterPosition(coin,name,position,ticker,now,cache=true){
 if(!position||position.ticker!==ticker||!['UP','DOWN'].includes(position.side)||
    !Number.isFinite(position.at)||position.at>now)return;
 const key=coin+'/'+name;
 const saved=hunterPositions.get(key);
 if(saved?.ticker===ticker){
  if(saved.closedAt&&(!position.closedAt||position.closedAt<saved.closedAt))return;
  if(!position.closedAt&&(position.lastAt??position.at)<(saved.lastAt??saved.at))return;
 }else if(saved&&(saved.at>=position.at||!saved.closedAt))return;
 hunterPositions.set(key,position);
 if(cache){
  try{
   const rows=[...hunterPositions].map(([id,row])=>[...id.split('/'),row]);
   localStorage.setItem(paperPositionCache,JSON.stringify(rows));
  }catch{}
 }
}
const modeledScalpCost=price=>Math.ceil(7*price*(1-price))/100+.01;
function currentScalpBid(coin,position,now){
 const book=scalperBooks.get(coin);
 if(book?.ticker!==position.ticker||book.at<=position.at||now<book.at||now-book.at>5000||
    book.at>=position.expiresAt)return null;
 const level=position.side==='UP'?book.yes:book.no;
 return level?.size>=1&&level.price>0&&level.price<1?level.price:null;
}
const scalpNet=(position,bid)=>bid-position.ask-(position.entryCost??modeledScalpCost(position.ask))-modeledScalpCost(bid);
let sharedScalpCall=null;
function paintV8(){
 const shared=sharedV8.find(row=>row.asset===selectedCoin);
 const snapshot=shared?.v8;
 const hunter=shared?.scalpHunter;
 const age=snapshot?Date.now()-snapshot.at:Infinity;
 const fresh=age>=0&&age<=30000&&Date.now()<snapshot.expiresAt;
 box.dataset.radar=fresh?snapshot.radar:'WAIT';
 v8Radar.classList.add('bt-v9-radar-status');
 v8Radar.textContent=fresh?'V8 SHADOW · '+snapshot.radar+' · '+snapshot.regime+
  ' · '+Math.floor(age/1000)+'s since observation':'V8 SHADOW · Waiting for a fresh matching observation';
 v8Readouts.replaceChildren(...['A','B','C'].map(name=>{
  const line=document.createElement('p');
  line.className='bt-v9-engine';
  line.dataset.engine=name;
  const identity=document.createElement('strong');
  identity.className='bt-v9-identity';
  identity.textContent={A:'A · NOVA',B:'B · VOLT',C:'C · KITSUNE'}[name];
  const detail=document.createElement('span');
  const engine=fresh?snapshot.engines[name]:null;
  line.dataset.direction=engine?.decision||'SKIP';
  detail.textContent=(engine?engine.decision+(Number.isFinite(engine.ask)?' reference '+(engine.ask*100).toFixed(1)+'%':'')+' · modeled edge '+
   (engine.edge*100).toFixed(1)+'¢ · SHADOW':'Waiting for evidence');
  const freshHunter=hunter&&Date.now()-hunter.at<=30000?hunter:null;
  const idea=freshHunter?.ideas?.[name]||freshHunter?.experimental?.[name];
  if(idea){
   detail.textContent+=' · '+(idea.mode==='EXPERIMENTAL_SHADOW'?'EXPERIMENTAL · ':'')+idea.side+' scalp watch '+(idea.ask*100).toFixed(1)+'% → '+
    (idea.target*100).toFixed(1)+'% · '+idea.horizonSeconds+'s · historical hit rate '+
    Math.round(idea.observedHitRate*100)+'% ('+idea.sampleSize+' rounds) · modeled net '+
    (idea.estimatedNet*100).toFixed(1)+'¢ per contract'+
    (name==='B'&&Number.isFinite(idea.downside)?' · modeled downside '+trackerNet(idea.downside):'');
  }
  const now=Date.now();
  const paperKey=selectedCoin+'/'+name;
  if(hunter?.at<=now)rememberHunterPosition(selectedCoin,name,hunter.positions?.[name],shared?.ticker,now);
  const paperPosition=hunterPositions.get(paperKey);
  const paperValid=paperPosition&&(now<paperPosition.expiresAt||
   !paperPosition.closedAt||now-paperPosition.closedAt<=75000);
  const position=paperValid?paperPosition:null;
  const validPosition=Boolean(position);
  const closed=validPosition&&position.closedAt;
  const recentExit=closed&&now>=position.closedAt&&now-position.closedAt<=75000;
   const audit=trackerAudit&&trackerAudit.ticker===shared?.ticker?trackerAudit.engines[name]:null;
  const watch=['UP','DOWN'].find(side=>audit?.sides[side]?.firstSignal?.early&&
   now>=audit.sides[side].firstSignal.at&&now-audit.sides[side].firstSignal.at<=75000&&fresh);
  let action=watch?'EARLY SCALP WATCH '+watch:['UP','DOWN'].includes(idea?.side??engine?.decision)?'WATCH '+(idea?.side??engine.decision):'SKIP',
   tone=watch?'hold':'skip',icon=watch?'◈':'—',mode='';
  if(recentExit){
   const settled=position.reason==='OFFICIAL_SETTLEMENT';
   const profitable=position.net>0;
   const exitLabel=settled?'SETTLED':position.reason==='STOP_LOSS'?'SELL FAST':
    profitable&&['TAKE_PROFIT','TRAILING_EXIT'].includes(position.reason)?'TAKE PROFIT':'EXIT';
   action=exitLabel+' '+position.side;
   tone=profitable?'profit':'sell';
   icon=tone==='profit'?'◆':'✕';mode='PAPER';
  }else if(validPosition&&!closed){
   const awaitingSettlement=now>=position.expiresAt;
   const entry=!awaitingSettlement&&now-position.at<30000;
   action=(entry?'BUY ':'HOLD ')+position.side+(awaitingSettlement?' · AWAITING SETTLEMENT':'');
   tone=entry?position.side.toLowerCase():'hold';
   icon=entry?(position.side==='UP'?'▲':'▼'):'Ⅱ';mode='PAPER';
  }
  if(validPosition){
   detail.textContent='Entry '+(position.ask*100).toFixed(1)+'%';
   const liveBid=closed?null:currentScalpBid(selectedCoin,position,now);
   if(closed){
    if(position.reason)detail.textContent+=' · '+position.reason.replaceAll('_',' ').toLowerCase();
    if(Number.isFinite(position.bid))detail.textContent+=' · exit '+(position.bid*100).toFixed(1)+'%';
    if(Number.isFinite(position.net))detail.textContent+=' · CLOSED · NET '+(position.net>=0?'PROFIT ':'LOSS ')+trackerNet(position.net);
   }else if(liveBid!==null){
    detail.textContent+=' · bid '+(liveBid*100).toFixed(1)+'% · modeled net '+(scalpNet(position,liveBid)*100).toFixed(1)+'¢';
   }else detail.textContent+=' · waiting for fresh exit bid';
   if(paperValid&&now>=position.at)detail.textContent+=' · fill age '+((now-position.at)/1000).toFixed(1)+'s';
   if(paperValid&&Number.isFinite(position.peakBid))detail.textContent+=' · best bid '+trackerPrice(position.peakBid);
   if(!closed&&Number.isFinite(position.peakNet??position.peak))
    detail.textContent+=' · peak net '+trackerNet(position.peakNet??position.peak);
  }
  if(sharedScalpCall?.coin===selectedCoin&&Date.now()-sharedScalpCall.at<=5000){
   detail.textContent+=' · Shared scalper reference: '+sharedScalpCall.label+' · '+sharedScalpCall.ticker;
   if(!validPosition){
    action=sharedScalpCall.label;
    tone=sharedScalpCall.tone;
    icon='◈';
    mode='REFERENCE';
   }
  }
  const label=icon+' '+action+(mode?' · '+mode:'');
  const badgeKey=[selectedCoin,position?.ticker??shared?.ticker,label].join('/');
  let badge=engineBadges.get(name);
  if(badge?.dataset.key!==badgeKey){
   badge=document.createElement('strong');
   badge.className='bt-engine-action';
   badge.dataset.key=badgeKey;
   badge.dataset.tone=tone;
   badge.textContent=label;
   engineBadges.set(name,badge);
   if(tone!=='skip'&&!reducedMotion.matches&&!document.body.classList.contains('bt-arcade-muted')){
    requestAnimationFrame(()=>badge.animate?.([
     {opacity:1},{opacity:.66},{opacity:1}
    ],{duration:name==='B'?550:420,iterations:name==='B'?2:1}));
   }
  }
  line.append(identity,badge,detail);
  return line;
 }));
}
window.addEventListener('banktrades:shared-signals',event=>{
 sharedV8=Array.isArray(event.detail)?event.detail:[];
 paintV8();
});
const researchRowStyle='margin:6px 0;padding:8px;border:1px solid #526aaf;border-radius:9px;font-size:13px;line-height:1.4';
function bestBid(book,side,minSize=1){
  const dollars=book?.[side+'_dollars'];
  const levels=dollars??book?.[side];
  let best=null;
  for(const level of Array.isArray(levels)?levels:[]){
    const price=Number(level?.[0])/(dollars?1:100),size=Number(level?.[1]);
    if(!Number.isFinite(price)||price<=0||price>=1||!Number.isFinite(size)||size<=0||size<minSize)continue;
    if(!best||price>best.price)best={price,size};
  }
  return best;
}
// One-contract research estimate. Reserve a cent per leg for slippage.
function estimatedCost(price){return Math.ceil(7*price*(1-price))/100+.01}
function createScalperBots(coin){
const shadow=document.createElement('p');
shadow.style.cssText=researchRowStyle;
const shadowSignal=document.createElement('strong');
shadowSignal.style.cssText='display:inline-block;margin:0 6px 4px 0;padding:3px 8px;border:1px solid currentColor;border-radius:6px';
shadowSignal.hidden=true;
shadowSignal.style.display='none';
const shadowDetail=document.createElement('span');
shadowDetail.textContent='V5 SHADOW · Waiting for '+coin+' trades and executable depth';
shadow.append(shadowSignal,shadowDetail);
const readouts=document.createElement('div');
readouts.append(shadow);

const journalKey='banktrades:'+coin.toLowerCase()+'-v5-shadow-v1';
let journal=[],shadowPosition=null,shadowMarket=null,bookBusy=false,lastRound=null;
try{
  const saved=JSON.parse(localStorage.getItem(journalKey)||'[]');
  if(Array.isArray(saved))journal=saved.slice(-400);
}catch{}
// An open simulation interrupted by navigation has no verified exit.
const lastRecord=journal.at(-1);
if(lastRecord?.event==='ENTRY')record({event:'INTERRUPTED',ticker:lastRecord.ticker});
const evaluated=new Set(journal.filter(x=>x.event==='ENTRY').map(x=>x.ticker));
const trades=[];
const recentTradeIds=new Map();
let socket,reconnectAt=0;
function record(entry){
  journal.push({at:Date.now(),...entry});
  journal=journal.slice(-400);
  try{localStorage.setItem(journalKey,JSON.stringify(journal))}catch{}
}
function connectTrades(){
  if(document.hidden||Date.now()<reconnectAt||socket?.readyState<=1)return;
  reconnectAt=Date.now()+5000;
  try{
    socket=new WebSocket('wss://advanced-trade-ws.coinbase.com');
    socket.onopen=()=>socket.send(JSON.stringify({type:'subscribe',channel:'market_trades',product_ids:[coin+'-USD']}));
    socket.onmessage=({data})=>{
      let message;
      try{message=JSON.parse(data)}catch{return}
      if(message.channel!=='market_trades')return;
      const now=Date.now();
      for(const event of message.events||[]){
        if(event.type!=='update')continue;
        for(const trade of event.trades||[]){
          const time=Date.parse(trade.time),price=Number(trade.price),size=Number(trade.size);
          if(trade.product_id!==coin+'-USD'||time>now+2000||time<now-30000||
             !Number.isFinite(time)||!Number.isFinite(price)||price<=0||!Number.isFinite(size)||size<=0||
             !['BUY','SELL'].includes(trade.side)||!trade.trade_id||recentTradeIds.has(trade.trade_id)||
             (trades.length&&time<trades.at(-1).time))continue;
          recentTradeIds.set(trade.trade_id,time);
          // Coinbase publishes the maker side. Aggressor direction is the opposite.
          trades.push({time,price,flow:trade.side==='SELL'?size:-size});
        }
      }
      for(const [id,time] of recentTradeIds){
        if(time>=now-30000&&recentTradeIds.size<=5000)break;
        recentTradeIds.delete(id);
      }
      while(trades.length&&(trades[0].time<now-30000||trades.length>5000))trades.shift();
    };
  }catch{}
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden)socket?.close();
});
let predator, predatorWatch=null, predatorResults=[];
const predatorPanel=document.createElement('p');
if(coin==='BTC'){
 predatorPanel.className='bt-v9-engine';
 predatorPanel.textContent='BTC PREDATOR · Starting forward research';
 readouts.prepend(predatorPanel);
 try{predatorResults=JSON.parse(localStorage.getItem('bt:predator:v10')||'[]')}catch{}
 if(!Array.isArray(predatorResults))predatorResults=[];
 import('/btc-predator.js?v=10').then(module=>{predator=module}).catch(()=>{
  predatorPanel.textContent='BTC PREDATOR · Research module unavailable';
 });
}
function updatePredator(input){
 if(!predator)return;
 const observation=predator.predatorObservation({...input,trades});
 if(!observation){predatorPanel.textContent='BTC PREDATOR · Waiting for fresh BTC tape and depth';return;}
 if(predatorWatch&&predatorWatch.ticker!==observation.ticker)predatorWatch=null;
 if(predatorWatch){
  predatorWatch=predator.advancePredatorWatch(predatorWatch,observation);
  if(predatorWatch.closedAt){
   predatorResults=[...predatorResults,predatorWatch].slice(-160);
   try{localStorage.setItem('bt:predator:v10',JSON.stringify(predatorResults))}catch{}
   predatorPanel.dataset.direction=predatorWatch.side;
   predatorPanel.textContent='BTC PREDATOR · '+predatorWatch.reason+' · SHADOW'+
    (predatorWatch.reason==='UNSCORED_GAP'?'':' · modeled net '+(predatorWatch.net*100).toFixed(1)+'¢')+
    (predatorWatch.leadMs===null||predatorWatch.leadMs===undefined?'':' · momentum lead '+(predatorWatch.leadMs/1000).toFixed(1)+'s');
   predatorWatch=null;
   return;
  }
  predatorPanel.textContent='BTC PREDATOR · HOLD · SHADOW · bid '+(predatorWatch.bid*100).toFixed(1)+
   '% · modeled net '+(predatorWatch.net*100).toFixed(1)+'¢';
  return;
 }
 if(!predatorResults.some(row=>row.ticker===observation.ticker))predatorWatch=predator.openPredatorWatch(observation);
 if(!predatorWatch){
  predatorPanel.dataset.direction='SKIP';
  predatorPanel.textContent='BTC PREDATOR · WAIT · No early setup · '+predatorResults.length+' local research records';
  return;
 }
 predatorPanel.dataset.direction=predatorWatch.side;
 predatorPanel.textContent='BTC PREDATOR — EARLY OPPORTUNITY DETECTED · SHADOW '+predatorWatch.side+
  ' · ask '+(predatorWatch.ask*100).toFixed(1)+'% ('+predatorWatch.quantity+' shown) · research target '+
  (predatorWatch.target*100).toFixed(1)+'% · modeled target net '+(predatorWatch.estimatedNet*100).toFixed(1)+
  '¢ · 30s trial · uncalibrated · Coinbase event-to-display '+(Date.now()-predatorWatch.sourceEventAt)+'ms';
}
const cents=value=>Math.round(value*100)+'¢ / '+Math.round(value*100)+'%';
// V6 consumes the same timestamped book and trade tape as V5.
const challenger=document.createElement('p');
challenger.style.cssText=shadow.style.cssText;
challenger.textContent='V6 SHADOW · Waiting for a shared market snapshot';
readouts.append(challenger);
const v6Key='banktrades:'+coin.toLowerCase()+'-v6-forward-v1';
const horizons=[5,15,30,60,180];
let v6Log=[],pending=[],priorBook=null,v6Position=null,lastForecast=0;
try{
  const saved=JSON.parse(localStorage.getItem(v6Key)||'[]');
  if(Array.isArray(saved))v6Log=saved.filter(row=>row&&typeof row==='object').slice(-1200);
}catch{}
const finishedForecasts=new Set(v6Log.filter(row=>['OUTCOME','MISSED_OUTCOME'].includes(row.event)).map(row=>row.id));
pending=v6Log.filter(row=>row.event==='FORECAST'&&typeof row.id==='string'&&!finishedForecasts.has(row.id)&&
  horizons.includes(row.horizon)&&Number.isFinite(row.due)&&Number.isFinite(row.spot)&&
  Number.isFinite(row.probability)&&row.probability>0&&row.probability<1);
lastForecast=v6Log.reduce((latest,row)=>row.event==='FORECAST'&&Number.isFinite(row.at)&&row.at<=Date.now()?Math.max(latest,row.at):latest,0);
const v6Entries=new Set(v6Log.filter(row=>row.event==='ENTRY').map(row=>row.ticker));
const v6Finished=new Set(v6Log.filter(row=>['EXIT','UNRESOLVED'].includes(row.event)).map(row=>row.ticker));
function saveV6(rows){
  if(!rows.length)return;
  v6Log=v6Log.concat(rows).slice(-1200);
  try{localStorage.setItem(v6Key,JSON.stringify(v6Log))}catch{}
}
saveV6(v6Log.filter(row=>row.event==='ENTRY'&&!v6Finished.has(row.ticker))
  .map(row=>({event:'UNRESOLVED',ticker:row.ticker,at:Date.now(),reason:'Browser session interrupted'})));
const bounded=value=>Math.max(-1,Math.min(1,value));
function tapeStats(rows){
  const volume=rows.reduce((sum,t)=>sum+Math.abs(t.flow),0);
  return {
    flow:volume?rows.reduce((sum,t)=>sum+t.flow,0)/volume:0,
    move:rows.length>1?rows.at(-1).price-rows[0].price:0
  };
}
function scoreOutcomes(now){
  const settled=[];
  pending=pending.filter(forecast=>{
    const trade=trades.find(row=>row.time>=forecast.due);
    if(trade&&trade.time<=forecast.due+2000){
      const outcome=trade.price>forecast.spot?1:trade.price<forecast.spot?0:null;
      settled.push({event:'OUTCOME',id:forecast.id,at:now,horizon:forecast.horizon,outcome,
        observedAt:trade.time,price:trade.price,probability:forecast.probability});
      return false;
    }
    if(now>forecast.due+2000){
      settled.push({event:'MISSED_OUTCOME',id:forecast.id,at:now,horizon:forecast.horizon});
      return false;
    }
    return true;
  });
  saveV6(settled);
}
function updateV6({market,yes,no,spread,current,remaining,latency}){
  const ticker=market.ticker,latest=trades.at(-1);
  const rows=trades.filter(t=>t.time>=current-15000);
  const ready=rows.length>=10&&latest.time-rows[0].time>=5000&&current-latest.time<=5000;
  const slow=tapeStats(rows),fast=tapeStats(rows.filter(t=>t.time>=current-5000));
  const depth=(yes.size-no.size)/(yes.size+no.size);
  const previous=priorBook?.ticker===ticker&&current-priorBook.at<=12000?priorBook:null;
  const implied=(yes.price+1-no.price)/2;
  const drift=previous?implied-previous.implied:0;
  const thinning=previous&&(yes.size+no.size)<previous.size*.5;
  const widening=previous&&spread>previous.spread+.015;
  priorBook={ticker,at:current,implied,size:yes.size+no.size,spread};
  const scale=Math.max(coin==='BTC'?5:(latest?.price??1)*.00006,...rows.map(t=>Math.abs(t.price-(latest?.price??0))));
  const momentum=bounded(slow.move/scale);
  const acceleration=bounded(fast.flow-slow.flow);
  const tapeScore=bounded(.55*slow.flow+.25*momentum+.20*acceleration);
  const bookScore=bounded(.55*depth+.45*bounded(drift/.025));
  const signal=.75*tapeScore+.25*bookScore;
  const reversal=Math.abs(slow.flow)>=.25&&fast.flow*slow.flow<-.10;
  if(ready&&current-lastForecast>=30000){
    lastForecast=current;
    const forecasts=horizons.map(horizon=>({
      event:'FORECAST',id:ticker+'|'+current+'|'+horizon,ticker,at:current,horizon,
      due:current+horizon*1000,observedAt:latest.time,spot:latest.price,probability:.5+.38*signal/Math.sqrt(1+horizon/30)
    }));
    pending.push(...forecasts);
    saveV6(forecasts);
  }
  const exits=v6Log.filter(row=>row.event==='EXIT'&&Number.isFinite(row.pnl));
  const v5Exits=new Map(journal.filter(row=>row.event==='EXIT'&&Number.isFinite(row.pnl)).map(row=>[row.ticker,row.pnl]));
  const matched=exits.filter(row=>v5Exits.has(row.ticker));
  const pairedV5=matched.map(row=>v5Exits.get(row.ticker));
  const pairedV6=matched.map(row=>row.pnl);
  const summarizeNet=values=>{
    const wins=values.filter(value=>value>0).length;
    const losses=values.filter(value=>value<0).length;
    const net=values.reduce((sum,value)=>sum+value,0);
    return wins+'W/'+losses+'L · '+(net*100).toFixed(1)+'¢ net';
  };
  const outcomes=v6Log.filter(row=>row.event==='OUTCOME'&&row.outcome!==null);
  const correct=outcomes.filter(row=>(row.probability>=.5?1:0)===row.outcome).length;
  const brier=outcomes.length?outcomes.reduce((sum,row)=>sum+(row.probability-row.outcome)**2,0)/outcomes.length:null;
  const suffix=' · Flow '+Math.round(slow.flow*100)+'% · Depth imbalance '+Math.round(depth*100)+'% · Book request '+latency+'ms'+
    (reversal?' · Reversal warning':'')+' · Matched closed trades '+matched.length+
    (matched.length?' · V5 '+summarizeNet(pairedV5)+' · V6 '+summarizeNet(pairedV6):'')+
    (brier===null?'':' · Spot direction '+correct+'/'+outcomes.length+' · Brier '+brier.toFixed(3));
  const show=text=>{challenger.textContent='V6 SHADOW · '+text+suffix};
  if(v6Position&&v6Position.ticker!==ticker)closeV6Unresolved(current);
  if(v6Position){
    const position=v6Position;
    const bid=position.side==='UP'?yes.price:no.price;
    const pnl=bid-position.ask-position.cost-estimatedCost(bid);
    position.peak=Math.max(position.peak,pnl);
    const adverse=position.side==='UP'?signal<-.35:signal>.35;
    const reason=remaining<=30?'TIME EXIT':bid-position.entryBid<=-.049999||(ready&&adverse&&reversal)?'SELL FAST':
      pnl>=.08?'TAKE PROFIT':position.peak>=.04&&position.peak-pnl>=.025?'TRAIL PROFIT':'';
    if(reason){
      saveV6([{event:'EXIT',ticker,at:current,side:position.side,bid,pnl,reason}]);
      v6Position=null;
    }
    show((reason||'HOLD '+position.side)+' · '+cents(bid)+' · Est. net '+(pnl*100).toFixed(1)+'¢');
    return;
  }
  if(v6Entries.has(ticker)){show('ROUND LOGGED');return}
  const strike=Number(market.floor_strike);
  if(!ready||!Number.isFinite(strike)||strike<=0){show('WAIT · Fresh tape or threshold unavailable');return}
  if(remaining<75){show('SKIP ROUND · Closing window');return}
  if(!previous||widening||thinning||spread>.03001||reversal){
    show('WAIT · Book or reversal risk');return;
  }
  const side=signal>.28?'UP':signal<-.28?'DOWN':null;
  const thresholdScore=bounded((latest.price-strike)/Math.max(10,scale*Math.sqrt(remaining/15)));
  const upValue=Math.max(.04,Math.min(.96,.5+.32*thresholdScore+.14*signal));
  const ask=1-(side==='UP'?no.price:yes.price),cost=estimatedCost(ask);
  const edge=(side==='UP'?upValue:1-upValue)-ask-cost-.025;
  if(!side||edge<.05||ask<.10||ask>.88){show('WAIT FOR BETTER PRICE · No qualifying edge');return}
  v6Position={ticker,side,ask,cost,entryBid:side==='UP'?yes.price:no.price,peak:-Infinity};
  v6Entries.add(ticker);
  saveV6([{event:'ENTRY',at:current,ticker,side,ask,cost,edge,signal,depth,spread,latency}]);
  show('ENTER NOW '+side+' · '+cents(ask)+' · Est. settlement edge '+(edge*100).toFixed(1)+'¢');
}
function closeV6Unresolved(at){
  if(!v6Position)return;
  saveV6([{event:'UNRESOLVED',ticker:v6Position.ticker,at,reason:'No fresh exit before rollover'}]);
  v6Position=null;
}

async function scanShadow(){
  if(document.hidden||bookBusy)return;
  connectTrades();
  const market=shadowMarket,now=Date.now();
  const left=(Date.parse(market?.close_time)-now)/1000;
  scoreOutcomes(now);
  if(v6Position&&(v6Position.ticker!==market?.ticker||left<=0))closeV6Unresolved(now);
  challenger.textContent='V6 SHADOW · Waiting for a fresh shared snapshot';
  if(lastRound&&Date.parse(lastRound.close)<=now){
    if(!evaluated.has(lastRound.ticker))record({event:'SKIP',ticker:lastRound.ticker,reason:lastRound.reason});
    lastRound=null;
  }
  if(market&&left>0&&lastRound?.ticker!==market.ticker){
    lastRound={ticker:market.ticker,close:market.close_time,reason:'No completed scan'};
  }
  const set=(message,action,side)=>{
    if(lastRound?.ticker===market?.ticker&&lastRound)lastRound.reason=message;
    const exits=journal.filter(row=>row.event==='EXIT'&&Number.isFinite(row.pnl));
    const net=exits.reduce((total,row)=>total+row.pnl,0);
    const label=action&&side?action+' '+side:'';
    const color=action==='BUY'||action==='TAKE PROFIT'?'#a7f3d0':action==='HOLD'?'#fef08a':'#fecaca';
    const background=action==='BUY'||action==='TAKE PROFIT'?'#064e3b':action==='HOLD'?'#713f12':'#7f1d1d';
    shadowSignal.hidden=!label;
    shadowSignal.style.display=label?'inline-block':'none';
    shadowSignal.style.color=color;
    shadowSignal.style.background=background;
    if(shadowSignal.textContent!==label)shadowSignal.textContent=label;
    shadowDetail.textContent='V5 SHADOW · '+message+' · Local simulated exits '+exits.length+
      ' · Est. total '+(net*100).toFixed(1)+'¢';
  };
  if(shadowPosition&&(shadowPosition.ticker!==market?.ticker||left<=0)){
    record({event:'UNRESOLVED',ticker:shadowPosition.ticker,reason:'No fresh executable exit before rollover'});
    shadowPosition=null;
  }
  if(!market||!(left>0&&left<=900)){set('Waiting for an open '+coin+' round');return}
  const latest=trades.at(-1),recent=trades.filter(t=>t.time>=now-15000);
  const tapeReady=latest&&now-latest.time<=5000&&recent.length>=10&&latest.time-recent[0].time>=5000;
  const needsScalpBook=scalperEngines.some(name=>{
   const position=hunterPositions.get(coin+'/'+name);
   return position?.ticker===market.ticker&&!position.closedAt;
  });
  if(!needsScalpBook&&!tapeReady&&!shadowPosition&&!v6Position&&!predatorWatch){set('Waiting for fresh Coinbase trade flow');return}
  bookBusy=true;
  try{
    const start=performance.now();
    const response=await fetch('/api/data?mode=orderbook&ticker='+encodeURIComponent(market.ticker),
      {cache:'no-store',signal:AbortSignal.timeout(4000)});
    const data=response.ok?await response.json():null;
    const current=Date.now(),remaining=(Date.parse(market.close_time)-current)/1000;
    if(!data||Math.abs(current-Date.parse(data.fetched_at))>5000||!Number.isFinite(Date.parse(data.fetched_at))||
       shadowMarket?.ticker!==market.ticker||remaining<=0){set('Waiting for fresh Kalshi depth');return}
    const book=data.orderbook?.orderbook_fp??data.orderbook;
    const yes=bestBid(book,'yes'),no=bestBid(book,'no');
    if(!yes||!no||yes.price+no.price>=1){set('Waiting for a valid two-sided book');return}
    scalperBooks.set(coin,{ticker:market.ticker,at:Date.parse(data.fetched_at),yes,no});
    if(coin===selectedCoin){paintV8();if(superTracker.open)paintSuperTracker();}
    const spread=1-yes.price-no.price,latency=Math.round(performance.now()-start);
    if(coin==='BTC')updatePredator({ticker:market.ticker,now:current,bookAt:Date.parse(data.fetched_at),remaining,yes,no});
    try{updateV6({market,yes,no,spread,current,remaining,latency})}
    catch{challenger.textContent='V6 SHADOW · Snapshot evaluation failed'}
    const position=shadowPosition;
    if(position){
      const bid=position.side==='UP'?yes.price:no.price;
      const pnl=bid-position.ask-position.cost-estimatedCost(bid);
      position.peak=Math.max(position.peak,pnl);
      const exit=remaining<=30?'TIME EXIT':bid-position.entryBid<=-.049999?'SELL FAST':pnl>=.08?'TAKE PROFIT':
        position.peak>=.04&&position.peak-pnl>=.03?'TRAILING EXIT':'';
      if(exit){
        record({event:'EXIT',ticker:market.ticker,side:position.side,bid,pnl,estimatedCosts:position.cost+estimatedCost(bid),reason:exit});
        shadowPosition=null;
      }
      set('Bid '+cents(bid)+' · Est. net '+(pnl*100).toFixed(1)+'¢ · '+Math.ceil(remaining)+'s left',exit||'HOLD',position.side);
      return;
    }
    if(evaluated.has(market.ticker)){
      const closed=journal.findLast(row=>row.ticker===market.ticker&&row.event==='EXIT');
      if(closed)set('Exit logged · Bid '+cents(closed.bid)+' · Est. net '+(closed.pnl*100).toFixed(1)+'¢',closed.reason,closed.side);
      else set('Round logged · one shadow entry per round');
      return;
    }
    const strike=Number(market.floor_strike);
    if(!tapeReady||current-latest.time>5000||!Number.isFinite(strike)||strike<=0){
      set('Waiting for fresh trade flow and a numeric Kalshi threshold');return;
    }
    const volume=recent.reduce((sum,t)=>sum+Math.abs(t.flow),0);
    const pressure=recent.reduce((sum,t)=>sum+t.flow,0)/volume;
    const momentum=latest.price-recent[0].price;
    const prices=recent.map(t=>t.price);
    const range=Math.max(...prices)-Math.min(...prices);
    const horizon=Math.max(coin==='BTC'?8:latest.price*.0001,range*Math.sqrt(remaining/15));
    // Heuristic fair value for research. This score is intentionally uncalibrated.
    const up=1/(1+Math.exp(-1.6*(latest.price-strike+momentum*.5)/horizon));
    const side=pressure>.2&&momentum>0?'UP':pressure<-.2&&momentum<0?'DOWN':null;
    const probability=side==='UP'?up:1-up;
    const ask=1-(side==='UP'?no.price:yes.price);
    const cost=estimatedCost(ask);
    const edge=probability-ask-cost-.015;
    const telemetry=' · spread '+(spread*100).toFixed(1)+'¢ · flow '+Math.round(pressure*100)+'% · depth '+latency+'ms';
    if(!side||spread>.03001||remaining<75||edge<.04||ask<.10||ask>.88){
      set('NO ENTRY · '+(!side?'Flow and momentum disagree':spread>.03001?'Wide spread':remaining<75?'Too close to expiry':'Price or estimated edge gate')+telemetry);
      return;
    }
    shadowPosition={ticker:market.ticker,side,ask,cost,entryBid:side==='UP'?yes.price:no.price,peak:-Infinity};
    evaluated.add(market.ticker);
    record({event:'ENTRY',ticker:market.ticker,side,ask,cost,edge,probability,pressure,spread,latency,remaining,spot:latest.price,strike});
    set('Entry '+cents(ask)+' · Heuristic value '+Math.round(probability*100)+'% · Est. edge '+(edge*100).toFixed(1)+'¢ · '+Math.ceil(remaining)+'s left'+telemetry,'BUY',side);
  }catch{set('Waiting for executable Kalshi depth')}
  finally{bookBusy=false}
}
setInterval(()=>{
  if(coin==='BTC'||coin===selectedCoin||shadowPosition||v6Position||
    ['A','B','C'].some(name=>{
     const position=hunterPositions.get(coin+'/'+name);
     return position&&!position.closedAt&&Date.now()<position.expiresAt;
    }))scanShadow();
  else socket?.close();
},5000);
return {readouts,predatorPanel:coin==='BTC'?predatorPanel:null,setMarket:market=>{shadowMarket=market}};


}
const bots=new Map();
function botsFor(coin){
  if(!bots.has(coin))bots.set(coin,createScalperBots(coin));
  return bots.get(coin);
}
const titan=document.createElement('p');
titan.style.cssText=researchRowStyle;
titan.textContent='🤖 TITAN V7 · Waiting for server research';
researchReadouts.append(titan);
let titanRequest=0;
async function refreshTitan(){
  if(document.hidden)return;
  const coin=selectedCoin,request=++titanRequest;
  try{
    const response=await fetch('/.netlify/functions/omega-live-health',{cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw Error('Research report unavailable');
    const health=await response.json();
    if(request!==titanRequest)return;
    const report=coin==='BTC'?health.titanShadow:health.titanShadows?.[coin];
    if(!report){titan.textContent='🤖 TITAN V7 · Waiting for a fresh server report';return}
    const latest=report.latest;
    if(latest&&coin==='BTC'){
      window.dispatchEvent(new CustomEvent('banktrades:titan-observation',{detail:{
        ticker:latest.ticker,at:latest.at,decision:latest.decision,scored:report.scored,trades:report.trades
      }}));
    }
    titan.textContent='🤖 TITAN V7 SHADOW · '+(latest?latest.decision+' · '+latest.reason.replaceAll('_',' ').toLowerCase():'Collecting qualified '+coin+' observations')+
      ' · '+report.scored+' officially scored rounds · '+report.trades+' simulated trades'+
      (report.scored?' · Titan / market Brier '+report.brier.toFixed(3)+' / '+report.marketBrier.toFixed(3):'')+
      (report.trades?' · Simulated net '+(report.simulatedNetPnl*100).toFixed(1)+'¢':'');
  }catch{if(request===titanRequest)titan.textContent='🤖 TITAN V7 · Server research unavailable'}
}


const scalpAction=scalper.querySelector('[data-action]');
const scalpIcon=scalper.querySelector('[data-icon]');
const scalpLabel=scalper.querySelector('[data-label]');
const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
const actionLooks={
  up:['🚀','#064e3b','#a7f3d0','translateY(-8px) rotate(-12deg)'],
  down:['☄️','#7f1d1d','#fecaca','translateY(8px) rotate(12deg)'],
  hold:['🛡️','#713f12','#fef08a','scale(1.24)'],
  profit:['💰','#064e3b','#a7f3d0','translateY(-7px) rotate(14deg)'],
  fast:['🚨','#7f1d1d','#fecaca','translateX(-8px) rotate(-16deg)'],
  exit:['🏁','#7f1d1d','#fecaca','rotate(18deg)'],
  wait:['🔎','#1e3a5f','#dbeafe',null]
};
let scalpMotion;
const scalpDetail=scalper.querySelector('[data-detail]');
const easyCoinButtons=[...document.querySelectorAll('#quickAssets button[data-quick-asset]')];
const coins=easyCoinButtons.map(button=>button.dataset.quickAsset);
const savedCoin=localStorage.getItem('btProCoin')||localStorage.getItem('btEasyAsset');
let selectedCoin=coins.includes(savedCoin)?savedCoin:'BTC';
let selectionVersion=0;
let selectedCommodity=null;
const picker=document.createElement('div');
picker.id='btProScalperCoinPicker';
picker.setAttribute('role','group');
picker.setAttribute('aria-label','All coin selectors · directly above Pro Scalper');
picker.style.cssText='display:grid!important;visibility:visible!important;position:relative!important;z-index:5;grid-template-columns:repeat(4,minmax(0,1fr));gap:7px;margin:0 0 10px;padding:8px;border:1px solid #22d3ee;border-radius:10px;background:#10243d;width:100%;box-sizing:border-box';
const buttons=easyCoinButtons.map(source=>{
  const coin=source.dataset.quickAsset;
  const button=document.createElement('button');
  button.type='button';
  button.dataset.coin=coin;
  const coinIcons={BTC:'₿',ETH:'◆',SOL:'◎',XRP:'✕',DOGE:'Ð',BNB:'⬡',HYPE:'H',ZEC:'ⓩ'};
  button.textContent=(coinIcons[coin]||'●')+' '+coin;
  button.style.cssText='display:block!important;visibility:visible!important;min-width:0;min-height:42px;white-space:nowrap;padding:5px 3px;font-size:12px;font-weight:900;color:#f8fafc;background:#173553;border:1px solid #22d3ee;border-radius:8px;box-shadow:0 0 7px #22d3ee33';
  button.addEventListener('click',()=>selectCoin(coin));
  picker.append(button);
  return button;
});
function paintCoin(){
  box.querySelector('h2').lastChild.textContent=' '+selectedCoin+' 15-MIN · LOCK & FLIP RADAR';
  scalper.querySelector('h2').textContent='⚡ '+selectedCoin+' 15-MIN PRO SCALPER';
  const bot=botsFor(selectedCoin);
  researchReadouts.replaceChildren(bot.readouts,titan);
  predatorSlot.replaceChildren(...(bot.predatorPanel?[bot.predatorPanel]:[]));
  paintV8();
  paintSuperTracker();
  refreshSuperTracker();
  selectedCommodity=null;
  window.dispatchEvent(new CustomEvent('banktrades:chart-market-select',{detail:{kind:'crypto',asset:selectedCoin}}));
  for(const button of buttons){
    const active=button.dataset.coin===selectedCoin;
    button.setAttribute('aria-pressed',String(active));
    button.style.background=active?'#8a7300':'transparent';
    button.style.border=active?'4px solid #ffd400':'1px solid rgba(255,255,255,.35)';
    button.style.color=active?'#fff7a8':'#f8fafc';
  }
}
function selectCoin(coin){
  if(coin===selectedCoin&&selectedCommodity===null)return;
  window.dispatchEvent(new CustomEvent('banktrades:scalper-voice-reset'));
  selectedCommodity=null;
  selectedCoin=coin;
  localStorage.setItem('btProCoin',coin);
  selectionVersion++;
  paintCoin();
  titan.textContent='🤖 TITAN V7 · Checking '+coin+' research';
  refreshTitan();
  waitForData('Checking '+coin+' market and spot feed');
  evaluate();
  if(coin==='BTC')refreshBtcEntryInputs();
}
window.addEventListener('banktrades:chart-market-select',({detail})=>{
 const asset=detail?.asset,kind=detail?.kind;
 if(kind!=='crypto'||!coins.includes(asset))return;
 const root=document.getElementById('multiMarketChartSelector');
 if(root)for(const item of root.querySelectorAll('.market-switch')){const active=item.dataset.kind===kind&&item.dataset.asset===asset;item.classList.toggle('active',active);item.setAttribute('aria-pressed',String(active));}
 if(selectedCoin!==asset||selectedCommodity!==null)selectCoin(asset);
 window.dispatchEvent(new CustomEvent('banktrades:select',{detail:asset}));
});

function mountScalper(){
  const feed=document.getElementById('btVerifiedAlertFeed');
  if(!feed)return false;
  const row=document.createElement('div');
  row.className='bt-command-grid';
  picker.className='bt-command-picker';
  feed.before(row);
  const title=box.querySelector('h2');
  title.style.cssText='margin:0 0 18px;font-size:clamp(20px,2vw,30px)';
  const icon=document.createElement('span');
  icon.setAttribute('aria-hidden','true');
  icon.textContent='📡';
  icon.style.display='inline-block';
  title.replaceChildren(icon,' BTC 15-MIN · LOCK & FLIP RADAR');
  const radarStatus=box.querySelector('#btcLockState');
  radarStatus.style.cssText='padding:12px;border:2px solid #67e8f9;border-radius:14px;background:#123354;color:#ecfeff;font-size:clamp(16px,1.6vw,24px);font-weight:800';
  if(!window.matchMedia('(prefers-reduced-motion: reduce)').matches){
    icon.animate?.([
      {transform:'rotate(-12deg) scale(1)'},
      {transform:'rotate(12deg) scale(1.16)'},
      {transform:'rotate(-12deg) scale(1)'}
    ],{duration:1800,iterations:Infinity,easing:'ease-in-out'});
  }
  const signalNotice=feed.nextElementSibling;
  if(signalNotice?.classList.contains('notice')&&signalNotice.nextElementSibling?.id==='liveTerminal')row.before(signalNotice);
  const terminal=document.getElementById('liveTerminal');
  const contract=document.getElementById('premiumChart')?.closest('.premium-panel');
  const spot=document.getElementById('btcSpotChart')?.closest('section');
  if(terminal&&contract&&spot){
    const column=(name,...panels)=>{
      const group=document.createElement('div');
      group.className='bt-command-column bt-command-'+name;
      group.append(...panels);
      return group;
    };
    row.classList.add('bt-command-stacked');
    const tools=document.createElement('div');
    tools.className='bt-command-tools';
    tools.style.cssText='display:grid;grid-template-columns:minmax(0,.82fr) minmax(0,1.18fr);gap:8px;align-items:start;min-width:0';
    const marketColumn=column('market');
    marketColumn.id='btCommandMarketContext';
    // Keep the official Pro Scalper panel unchanged; place live BTC context beside it.
    const scalperColumn=column('right',scalper);
    tools.append(scalperColumn,marketColumn);
    // Hard-mount the full coin selector as the first visible child of the
    // Pro Scalper column; this does not alter the scalper panel or its logic.
    scalperColumn.insertBefore(picker,scalperColumn.firstChild);
    row.append(column('left',feed),column('middle',terminal),tools);
    const attachMarketContext=()=>{
      const selector=document.getElementById('multiMarketChartSelector');
      const chart=document.getElementById('btcFiveSecondCandles');

      const desk=document.getElementById('btcMarketDesk');
      if(!desk||!selector||!chart)return false;
      if(chart.parentElement&&selector.parentElement!==chart.parentElement)chart.parentElement.insertBefore(selector,chart);
      if(desk.parentElement!==marketColumn)marketColumn.append(desk);
      return selector.nextElementSibling===chart;
    };
    if(!attachMarketContext()){
      const marketObserver=new MutationObserver(()=>{
        if(attachMarketContext())marketObserver.disconnect();
      });
      marketObserver.observe(document.body,{childList:true,subtree:true});
    }
    const chartCard=document.getElementById('proScalperOneSecondChart');
    const commodityPicker=document.createElement('div');
    commodityPicker.id='btCommodityChartPicker';
    commodityPicker.style.cssText='display:flex;flex-wrap:wrap;gap:7px;align-items:center;margin:8px 0 12px';
    const commodityLabel=document.createElement('span');
    commodityLabel.textContent='COMMODITIES · RESEARCH';
    commodityLabel.style.cssText='width:100%;font-size:10px;font-weight:900;letter-spacing:.1em;color:#b8c9e2';
    commodityPicker.append(commodityLabel);
    const commodityChoices=[['GOLD','🥇 GOLD'],['SILVER','🥈 SILVER'],['PLATINUM','⚪ PLATINUM'],['PALLADIUM','◉ PALLADIUM'],['COPPER','🟠 COPPER'],['OIL','🛢️ OIL'],['NATURAL GAS','🔥 GAS']];
    for(const [asset,label] of commodityChoices){
      const button=document.createElement('button');button.type='button';button.textContent=label;
      button.style.cssText='min-height:40px;padding:6px 10px;border:1px solid #64748b;border-radius:10px;background:#0c1b2e;color:#dbeafe;font-size:11px;font-weight:850';
      button.setAttribute('aria-pressed','false');
      button.addEventListener('click',()=>{
        selectedCommodity=asset;
        for(const coinButton of buttons){coinButton.setAttribute('aria-pressed','false');coinButton.style.background='transparent';coinButton.style.border='1px solid rgba(255,255,255,.35)';coinButton.style.color='#f8fafc';}
        for(const other of commodityPicker.querySelectorAll('button')){const on=other===button;other.setAttribute('aria-pressed',String(on));other.style.background=on?'#8a7300':'#0c1b2e';other.style.border=on?'3px solid #ffd400':'1px solid #64748b';other.style.color=on?'#fff7a8':'#dbeafe';}
        window.dispatchEvent(new CustomEvent('banktrades:chart-market-select',{detail:{kind:'commodity',asset}}));
        document.querySelector('[data-protab="commodities"]')?.click();
        document.getElementById('commodityRefresh')?.click();
        document.getElementById('pro-commodities')?.scrollIntoView({behavior:'smooth',block:'nearest'});
      });
      commodityPicker.append(button);
    }
    if(chartCard){chartCard.prepend(commodityPicker);}
    const research=document.createElement('details');
    research.id='btLowerResearchTools';
    research.className='bt-lower-research-tools';
    const summary=document.createElement('summary');
    summary.textContent='Additional research tools · Lock & Flip Radar · charts';
    research.append(summary,box,contract,spot);
    row.after(research);
    const paper=document.getElementById('paperTradeSignalsTitle')?.closest('section');
    if(paper)row.before(paper);
  }else{
    const paper=document.getElementById('paperTradeSignalsTitle')?.closest('section');
    if(paper)row.before(paper);
    row.append(feed,picker,box,scalper);
  }
  paintCoin();
  return true;
}
if(!mountScalper()){
  const observer=new MutationObserver(()=>{
    if(mountScalper())observer.disconnect();
  });
  observer.observe(document.body,{childList:true,subtree:true});
}

const scalpStorageKey='btOfficialScalpCallsV1';
function restoreScalpPositions(storage,now=Date.now()){
  const restored=new Map();
  try{
    const rows=JSON.parse(storage.getItem('btOfficialScalpCallsV1')||'[]');
    if(!Array.isArray(rows))return restored;
    for(const row of rows.slice(0,8)){
      const p=row?.position;
      if(!/^(BTC|ETH|SOL|XRP|DOGE|BNB|HYPE|ZEC)$/.test(row?.coin)||
         !p?.ticker?.startsWith('KX'+row.coin+'15M-')||!['up','down'].includes(p.side)||
         !Number.isFinite(p.entry)||p.entry<=0||p.entry>=100||
         !Number.isFinite(row.expiresAt)||row.expiresAt<=now||row.expiresAt>now+900000||
         ![null,'TIME EXIT','SELL FAST','TAKE PROFIT','EXIT · MOMENTUM REVERSED'].includes(p.exit)||
         (p.exit!=null&&(!Number.isFinite(p.exitBid)||p.exitBid<0||p.exitBid>100)))continue;
      const position={ticker:p.ticker,side:p.side,entry:p.entry,exit:p.exit,expiresAt:row.expiresAt,...(p.exit!=null?{exitBid:p.exitBid}:{})};
      if(Number.isFinite(p.entryAt)&&p.entryAt>0&&p.entryAt<=now)position.entryAt=p.entryAt;
      if(p.exit!=null&&position.entryAt&&Number.isFinite(p.exitAt)&&p.exitAt>=position.entryAt&&p.exitAt<=now)position.exitAt=p.exitAt;
      restored.set(row.coin,position);
    }
  }catch{}
  return restored;
}
const positions=restoreScalpPositions(localStorage);positions.delete('BTC');
function persistScalpPosition(coin,position,market,left){
  const expiresAt=position.expiresAt??(Date.parse(market.close_time)||Date.now()+left*1000);
  try{
    const previous=JSON.parse(localStorage.getItem(scalpStorageKey)||'[]');
    const rows=Array.isArray(previous)?previous:[];
    const saved=rows.filter(row=>row.coin!==coin&&row.expiresAt>Date.now());
    saved.push({coin,position:{...position},expiresAt});
    localStorage.setItem(scalpStorageKey,JSON.stringify(saved.slice(-8)));
  }catch{}
}
const scalpQuotes=new Map();
const btcScalpBookMaxAge=1800;
const btcEntryQuoteMaxAge=1000;
let btcScalpBookPending=false;
let latestBtcStreamQuote=null;
let btcEntryMarket=null,btcEntryDirection=null;
let btcListingPending=false,btcDirectionPending=false;
let paintedScalpAction;
const scalpEntryVisibleUntil=new WeakMap();
let btcServerClockOffset;
function scalpNow(coin='BTC'){
  return coin==='BTC'&&btcServerClockOffset!==undefined
    ?performance.now()+btcServerClockOffset:Date.now();
}
function showingScalpEntry(position,now=scalpNow(position.ticker.startsWith('KXBTC15M-')?'BTC':null)){
  return now<(position.entryAt?position.entryAt+1000:scalpEntryVisibleUntil.get(position)??0);
}
function showingScalpBuyAlert(position){
  return position.ticker.startsWith('KXBTC15M-')&&scalpNow()<position.entryAt+3000;
}
function visibleScalpExit(position){
  return showingScalpBuyAlert(position)?null:position?.exit;
}
function scalpEntryAction(position){
  return 'BUY '+position.side.toUpperCase()+' '+position.entry.toFixed(1)+'% ASK';
}
// Find the first BTC bid that meets the price-based exit rule and its fee check.
function btcScalpVoiceTarget(entry){
  if(!Number.isFinite(entry)||entry<=0||entry>=100)return null;
  const first=Math.min(8000,Math.ceil(Math.round(entry*100)*6/5));
  for(let ticks=first;ticks<=10000;ticks++){
    const bid=ticks/100;
    const net=(bid-entry)/100-estimatedCost(entry/100)-estimatedCost(bid/100);
    if(net>0.000001)return bid;
  }
  return null;
}
function scalpQuoteStatus(position,snapshot,now=scalpNow(position.ticker.startsWith('KXBTC15M-')?'BTC':null)){
  const fresh=snapshot?.ticker===position.ticker&&snapshot.at<=now+2000&&now-snapshot.at<=(snapshot.isOrderBook?btcScalpBookMaxAge:5000)&&now<snapshot.expiresAt;
  const bid=snapshot?.ticker===position.ticker?snapshot[position.side]:null;
  return {bid:Number.isFinite(bid)?bid:null,fresh:fresh&&Number.isFinite(bid)&&(!position.ticker.startsWith('KXBTC15M-')||snapshot.isOrderBook)};
}
function scalpVoiceFlip(position,quote){
  if(!scalpQuoteStatus(position,scalpQuotes.get(selectedCoin)).fresh||
     !Number.isFinite(quote?.ask)||quote.ask<=0||quote.ask>=100)return null;
  const side=position.side==='up'?'down':'up';
  const spread=quote.ask-quote.bid;
  const target=selectedCoin==='BTC'&&quote.ask>=35&&quote.ask<=80&&spread>=0&&spread<=3
    ?btcScalpVoiceTarget(quote.ask):null;
  return {side,ask:quote.ask,target};
}
const lastKaibotSignalAt=new Map();
function forwardOfficialScalperSignal(position,stage,action,bid){
  // BTC's server-side shared-call endpoint is the sole canonical author and
  // delivery path for this ticker. Do not race it with a browser-local signal
  // calculated from a separate quote/candle snapshot.
  if(position?.ticker?.startsWith('KXBTC15M-'))return;
  if(typeof fetch!=='function'||typeof window==='undefined'||!window.location?.origin)return;
  if(!position||!Number.isFinite(position.entry)||
     (stage==='exit'&&(!Number.isFinite(bid)||bid<=0||bid>100)))return;
  const now=scalpNow(position.ticker.startsWith('KXBTC15M-')?'BTC':null);
  // Preserve the timestamp created by the Pro Scalper decision itself.
  // Execution can then measure signal-to-order latency instead of treating
  // the later dashboard paint/network send time as the signal time.
  const sourceAt=stage==='entry'?position.entryAt:position.exitAt;
  const at=Number.isFinite(sourceAt)?sourceAt:now;
  if(at>now||now-at>10000)return;
  const key=position.ticker+':'+stage+':'+action+' '+position.side.toUpperCase()+':'+at;
  if(now-(lastKaibotSignalAt.get(key)||0)<900)return;
  lastKaibotSignalAt.set(key,now);
  const signal={source:'pro-scalper',ticker:position.ticker,side:position.side,stage,action,entry:position.entry,
    ...(stage==='exit'?{exitBid:bid}:{}),at,expiresAt:position.expiresAt??at+900000};
  let attempts=0;
  const send=async()=>{
    attempts++;
    try{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'scalper-event',signal})});
      const result=await response.json();
      const retryable=result.error==='EXECUTION_BUSY'||result.status==='ARMED_WAITING'&&['KALSHI_HTTP_429','ENTRY_QUOTE_UNAVAILABLE'].includes(result.reason);
      if(retryable&&attempts<4&&Date.now()-signal.at<8500){setTimeout(send,result.reason==='KALSHI_HTTP_429'?500:250);return;}
      window.dispatchEvent(new CustomEvent('banktrades:kaibot-delivery',{detail:{ticker:signal.ticker,stage,
        outcome:result.reason||result.error||result.status,signalAt:signal.at}}));
    }catch{if(attempts<4&&Date.now()-signal.at<8500)setTimeout(send,500);}
  };
  void send();
}
function showScalp(message,exitSide,ticker,flipRisk,oppositeQuote){
  let position=positions.get(selectedCoin);
  if(position?.expiresAt<=scalpNow(selectedCoin)){
    window.dispatchEvent(new CustomEvent('banktrades:scalper-voice-reset'));
    positions.delete(selectedCoin);
    position=null;
    paintScalpPrices(null);
  }
  const quoteStatus=position?scalpQuoteStatus(position,scalpQuotes.get(selectedCoin)):null;
  if(!ticker&&position){
    const feedMessage=message;
    const exit=visibleScalpExit(position);
    const action=exit||(showingScalpEntry(position)||showingScalpBuyAlert(position)?scalpEntryAction(position):'HOLD '+position.side.toUpperCase());
    exitSide=exit?position.side:null;
    ticker=position.ticker;
    message=action+' · Called BUY '+position.side.toUpperCase()+' at '+position.entry.toFixed(1)+'% · '+ticker+' · '+feedMessage;
    paintScalpPrices(position,exit);
  }
  const separator=message.indexOf(' · ');
  const action=separator<0?message:message.slice(0,separator);
  const detail=separator<0?'':message.slice(separator+3);
  const callLabel=exitSide?action+' '+exitSide.toUpperCase():action;
  const tracked=positions.get(selectedCoin),signalSide=exitSide||tracked?.side;
  if(ticker&&tracked?.ticker===ticker&&signalSide&&quoteStatus?.fresh){
    if(/^BUY (UP|DOWN)/.test(action)&&action.startsWith('BUY '+signalSide.toUpperCase()))
      forwardOfficialScalperSignal(tracked,'entry','BUY',quoteStatus.bid);
    else if(action.startsWith('HOLD '+signalSide.toUpperCase()))
      forwardOfficialScalperSignal(tracked,'exit','HOLD',quoteStatus.bid);
    else if(['TAKE PROFIT','SELL FAST','TIME EXIT'].includes(action)||action.startsWith('EXIT'))
      forwardOfficialScalperSignal(tracked,'exit',action.startsWith('EXIT')?'EXIT':action,quoteStatus.bid);
  }
  const liveLabel=quoteStatus?(quoteStatus.bid!=null?quoteStatus.bid.toFixed(2).replace(/0$/,'')+'% '+(quoteStatus.fresh?'LIVE BID':'LAST BID · STALE'):'BID UNAVAILABLE'):'';
  const label=callLabel+(liveLabel?' · '+liveLabel:'');
  sharedScalpCall=ticker?{coin:selectedCoin,ticker,label,at:Date.now(),tone:action==='TAKE PROFIT'?'profit':exitSide?'sell':'hold'}:null;
  scalpAction.classList.toggle('bt-hold-glow',action.startsWith('HOLD'));
  if(scalpLabel.textContent!==label)scalpLabel.textContent=label;
  if(paintedScalpAction!==callLabel){
    paintedScalpAction=callLabel;
    const kind=action.startsWith('BUY UP')?'up':action.startsWith('BUY DOWN')?'down'
      :action.startsWith('HOLD')?'hold':action==='TAKE PROFIT'?'profit':action==='SELL FAST'?'fast'
      :/^(TIME EXIT|EXIT)/.test(action)?'exit':'wait';
    const [icon,background,color,move]=actionLooks[kind];
    scalpAction.style.background=background;
    scalpAction.style.color=color;
    scalpAction.style.boxShadow='0 4px 0 '+background+', 0 0 18px '+color+'44';
    scalpIcon.textContent=icon;
    scalpMotion?.cancel();
    if(move&&!document.hidden&&!reducedMotion.matches&&!document.body.classList.contains('bt-arcade-muted')){
      scalpMotion=scalpIcon.animate?.([{transform:'none'},{transform:move},{transform:'none'}],
        {duration:kind==='fast'?300:550,iterations:kind==='fast'?3:2,easing:'ease-in-out'});
    }
  }
  if(scalpDetail.textContent!==detail)scalpDetail.textContent=detail;
  if(action.startsWith('HOLD ')&&position&&!position.exit&&position.ticker===ticker){
    const bid=quoteStatus.fresh?quoteStatus.bid:null;
    const risk=quoteStatus.fresh?flipRisk:'stale';
    if(risk){
      window.dispatchEvent(new CustomEvent('banktrades:scalper-voice',{
        detail:{stage:'hold',asset:selectedCoin,ticker,side:position.side,entry:position.entry,bid,risk,
          target:quoteStatus.fresh&&selectedCoin==='BTC'?btcScalpVoiceTarget(position.entry):null,
          flip:['watch','elevated','confirmed'].includes(risk)?scalpVoiceFlip(position,oppositeQuote):null,
          secondsLeft:Math.ceil((position.expiresAt-scalpNow(selectedCoin))/1000)}
      }));
    }
  }
}
const reversalReadings=new Map();
const latestScalpEvidence=new Map();
function confirmedScalpReversal(position,quotes,evidence,previous,now=Date.now()){
  if(!evidence)return {confirmed:false,reading:previous,risk:'unknown'};
  const opposite=position.side==='up'?'down':'up';
  const maximumAge=evidence.source==='tradingview'?20000:180000;
  const fresh=evidence.ticker===position.ticker&&Number.isFinite(evidence.at)&&evidence.at<=now&&now-evidence.at<=maximumAge;
  const aligned=quotes[opposite]?.bid>=50&&quotes[opposite]?.ask>quotes[position.side]?.ask;
  const risk=!fresh?'unknown':evidence.direction===opposite?(aligned?'elevated':'watch')
    :evidence.direction===position.side?'aligned':'mixed';
  if(!fresh||evidence.direction!==opposite||!aligned)return {confirmed:false,reading:null,risk};
  const same=previous?.ticker===position.ticker&&previous.source===evidence.source;
  if(same&&evidence.at<=previous.at)return {confirmed:false,reading:previous,risk:previous.count>=2?'confirmed':risk};
  const count=same&&evidence.at-previous.at>=1000&&evidence.at-previous.at<=maximumAge?previous.count+1:1;
  return {confirmed:count>=2,reading:{ticker:position.ticker,source:evidence.source,at:evidence.at,count},risk:count>=2?'confirmed':risk};
}
function scalpExitEvidence(coin,ticker){
 const feed=coin==='BTC'?sharedV8.find(row=>row.asset==='BTC')?.tradingView:null;
 if(feed?.ticker===ticker&&feed.status==='FRESH'&&['UP','DOWN'].includes(feed.direction)&&scalpNow(coin)-feed.candleCloseAt<=20000){
  return {ticker,direction:feed.direction.toLowerCase(),source:'tradingview',at:feed.candleCloseAt};
 }
 return latestScalpEvidence.get(coin);
}
let sharedBtcReadPending=false,sharedBtcWritePending=false;
const sharedBtcCallUrl='/.netlify/functions/btc-scalper-call';
function applySharedBtcCall(position){
  const now=scalpNow();
  if(!position||position.expiresAt<=now)return;
  const current=positions.get('BTC');
  const sameRound=current?.ticker===position.ticker;
  // A response already in flight can finish after a newer call or exit.
  if(current&&sameRound&&current.exit&&!position.exit)return;
  // The server's first accepted call is canonical for this 15-minute ticker;
  // a browser recalculation after a deploy must not replace its entry/side.
  positions.set('BTC',position);
  persistScalpPosition('BTC',position,{close_time:new Date(position.expiresAt).toISOString()},Math.max(0,(position.expiresAt-now)/1000));
  if(!sameRound){
    // Forward the official entry immediately; entry execution must not wait
    // for the separate BTC order-book display/exit-bid refresh to finish.
    if(typeof forwardOfficialScalperSignal==='function')forwardOfficialScalperSignal(position,'entry','BUY');
    reversalReadings.delete('BTC');
    window.dispatchEvent(new CustomEvent('banktrades:scalper-voice',{
      detail:{stage:'entry',action:'BUY',asset:'BTC',...position,target:btcScalpVoiceTarget(position.entry),
        restored:!!position.exit||!showingScalpBuyAlert(position)}
    }));
    refreshBtcScalpBook();
    if(showingScalpBuyAlert(position)){
      setTimeout(()=>{
        if(selectedCoin==='BTC'&&positions.get('BTC')?.ticker===position.ticker&&!refreshScalpExit()){
          showScalp('Waiting for the latest Kalshi bid');
        }
      },position.entryAt+3000-now);
    }
  }else if(position.exit&&now-position.exitAt<=3000){
    window.dispatchEvent(new CustomEvent('banktrades:scalper-voice',{
      detail:{stage:'exit',action:position.exit,asset:'BTC',...position}
    }));
  }
  if(selectedCoin==='BTC'&&!refreshScalpExit())showScalp('Waiting for the latest Kalshi bid');
}
async function refreshSharedBtcCall(){
  const current=positions.get('BTC');
  if(selectedCoin!=='BTC'||document.hidden||sharedBtcReadPending)return;
  sharedBtcReadPending=true;
  const hasMonotonicClock=typeof performance!=='undefined';
  const requestedAt=hasMonotonicClock?performance.now():null;
  try{
    const response=await fetch(sharedBtcCallUrl,{method:'POST',cache:'no-store',
      headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(2500)});
    if(response.ok){
      const {position,serverTime}=await response.json();
      if(Number.isFinite(serverTime))btcServerClockOffset=serverTime-(requestedAt+performance.now())/2;
      applySharedBtcCall(position);
    }
  }catch{}finally{sharedBtcReadPending=false;}
}
async function publishSharedBtcCall(proposal){
  if(sharedBtcWritePending)return;
  sharedBtcWritePending=true;
  try{
    const response=await fetch(sharedBtcCallUrl,{method:'POST',cache:'no-store',
      headers:{'Content-Type':'application/json'},body:JSON.stringify(proposal),signal:AbortSignal.timeout(2500)});
    if(response.ok)applySharedBtcCall((await response.json()).position);
  }catch{}finally{sharedBtcWritePending=false;}
}
function scalp(market,left,side,strong,quotes,feed,evidence){
  const ticker=market.ticker;
  // BTC display and execution must follow only the server-authored Pro Scalper call.
  // Never create a browser-local BTC entry or exit from a separate quote snapshot.
  if(selectedCoin==='BTC'){
    const official=positions.get('BTC');
    if(!official||official.ticker!==ticker||official.expiresAt<=scalpNow('BTC')){
      showScalp(feed?.enabled
        ?'WAITING · Awaiting fresh TradingView BTC 1s server-authored Pro Scalper call'
        :'WAITING · Official Pro Scalper is evaluating this round');
      return;
    }
    // Keep the original official entry ask visible during HOLD and exit calls.
    // The BTC-only rendering branch previously updated the call label but skipped
    // the shared BUY IN · ASK / CASH OUT panel, leaving the entry price blank.
    paintScalpPrices(official,official.exit);
    showScalp((official.exit||('HOLD '+official.side.toUpperCase()))+' · Following the official Pro Scalper call',
      official.exit?official.side:null,official.ticker);
    return;
  }
  let entered=false;
  let tracked=positions.get(selectedCoin);
  if(tracked?.ticker!==ticker)tracked=null;
  if(!tracked){
    let entrySide=side;
    if(feed?.enabled){
      const age=scalpNow(selectedCoin)-feed.candleCloseAt;
      if(left>840||left<420){
        showScalp('NO ENTRY · TradingView BTC entry window: 14:00–7:00 left');
        return;
      }
      if(feed.ticker!==ticker||feed.status!=='FRESH'||!(age>=0&&age<=20000)||
         !(Number(market.floor_strike)>0)||!['UP','DOWN'].includes(feed.direction)){
        showScalp('WAIT · Awaiting fresh TradingView BTC 1s direction for this round');
        return;
      }
      entrySide=feed.direction.toLowerCase();
      const {ask,bid}=quotes[entrySide];
      if(ask<35||ask>80||ask-bid>3){
        showScalp('NO ENTRY · TradingView '+feed.direction+' · Ask '+ask.toFixed(1)+'% · Requires 35–80% ask and spread ≤3 pts');
        return;
      }
    }else if(!strong||left<180||!['up','down'].includes(side)){
      showScalp('NO ENTRY · Waiting for aligned '+selectedCoin+' momentum and a tight spread');
      return;
    }
    tracked={ticker,side:entrySide,entry:quotes[entrySide].ask,entryAt:Date.now(),exit:null,expiresAt:Date.parse(market.close_time)||Date.now()+left*1000};
    // Restore the original browser Pro Scalper decision path for BTC.
    // Do not wait for the separate server sampler to independently agree:
    // the official decision below is forwarded directly to live execution.
    positions.set(selectedCoin,tracked);
    reversalReadings.delete(selectedCoin);
    entered=true;
    scalpEntryVisibleUntil.set(tracked,Date.now()+1000);
    // Dispatch from the strategy decision itself, not from a later UI repaint.
    if(typeof forwardOfficialScalperSignal==='function')forwardOfficialScalperSignal(tracked,'entry','BUY');
  }
  const announce=(stage,action,details)=>window.dispatchEvent(new CustomEvent('banktrades:scalper-voice',{
    detail:{stage,action,asset:selectedCoin,ticker,side:tracked.side,entry:tracked.entry,exitBid:tracked.exitBid,...details}
  }));
  const quote=quotes[tracked.side];
  const move=quote.bid-tracked.entry;
  const showingEntry=showingScalpEntry(tracked);
  const oppositeQuote=quotes[tracked.side==='up'?'down':'up'];
  let flipRisk;
  if(!tracked.exit&&!showingEntry){
    const reversal=confirmedScalpReversal(tracked,quotes,evidence,reversalReadings.get(selectedCoin));
    reversalReadings.set(selectedCoin,reversal.reading);
    flipRisk=reversal.risk;
    if(selectedCoin==='BTC'){
      const net=move/100-estimatedCost(tracked.entry/100)-estimatedCost(quote.bid/100);
      if(net>0.000001&&(quote.bid>=80||Math.round(quote.bid*100)*5>=Math.round(tracked.entry*100)*6||reversal.confirmed)){
        void publishSharedBtcCall({...tracked,exitBid:quote.bid});
      }
    }else if(reversal.confirmed)tracked.exit=move>0?'TAKE PROFIT':'SELL FAST';
  }
  const newExit=tracked.exit&&tracked.exitBid==null;
  if(newExit){
    tracked.exitBid=quote.bid;
    tracked.exitAt=Date.now();
  }
  if(entered||newExit)persistScalpPosition(selectedCoin,tracked,market,left);
  const liveMove=move.toFixed(1);
  const exit=visibleScalpExit(tracked);
  const action=exit||(showingEntry||showingScalpBuyAlert(tracked)?scalpEntryAction(tracked):'HOLD '+tracked.side.toUpperCase());
  const signalBid=exit?' · Bid at exit signal '+tracked.exitBid.toFixed(1)+'%':'';
  showScalp(action+' · '+ticker+' · '+Math.ceil(left)+'s left · Entry reference '+tracked.entry.toFixed(1)+'% · Current '+tracked.side.toUpperCase()+' bid '+quote.bid.toFixed(1)+'% · Current move '+(move>=0?'+':'')+liveMove+' pts'+signalBid,exit?tracked.side:null,ticker,flipRisk,oppositeQuote);
  paintScalpPrices(tracked,exit);
  if(newExit){
    const confirmedFlip=flipRisk==='confirmed';
    const flip=confirmedFlip?scalpVoiceFlip(tracked,oppositeQuote):null;
    announce('exit',tracked.exit.replace(' · ',' because '),{confirmedFlip,flip});
  }else if(entered){
    announce('entry','BUY',{target:null});
    const coin=selectedCoin;
    setTimeout(()=>{
      if(selectedCoin===coin&&positions.get(coin)===tracked)refreshScalpExit();
    },1000);
    // Keep the original BUY call visible for the full 3-second entry window.
    // At the deadline, repaint from the stored exit so a later live bid cannot
    // replace the bid that actually triggered the cash-out.
    setTimeout(()=>{
      if(selectedCoin!==coin)return;
      const current=positions.get(coin);
      if(current?.ticker!==tracked.ticker)return;
      // The server may replace the tracked object with its confirmed exit
      // while the BUY alert is visible. Read the current stored position,
      // then paint the immutable exit bid at the 3-second deadline.
      if(current.exit&&Number.isFinite(current.exitBid)){
        showScalp(current.exit+' · '+current.ticker+' · Bid at exit signal '+current.exitBid.toFixed(1)+'%',current.side,current.ticker);
        paintScalpPrices(current,current.exit);
      }else if(!refreshScalpExit()){
        showScalp('Waiting for the latest Kalshi bid');
      }
    },Math.max(0,tracked.entryAt+3000-Date.now()));
  }
}
// Each coin quote is delivered immediately, without waiting for slower peers or spot candles.
window.addEventListener('banktrades:kalshi-quote',({detail:row})=>receiveScalpListing(row));
function receiveScalpListing(row){
  const coin=row?.asset,market=row?.market,at=Date.parse(row?.quote_received_at),now=scalpNow(coin);
  if(!row?.available||!market?.ticker?.startsWith('KX'+coin+'15M-')||!Number.isFinite(at)||now-at>5000||at>now+2000)return;
  const expiresAt=Date.parse(market.close_time),up=price(market,'yes_bid'),down=price(market,'no_bid');
  if(!(expiresAt>now)||![up,down].every(value=>Number.isFinite(value)&&value>=0&&value<=100))return;
  if(coin==='BTC')rememberBtcEntryMarket({...market,quote_received_at:row.quote_received_at});
  const previous=scalpQuotes.get(coin);
  if(previous&&previous.at>=at)return;
  if(coin==='BTC'&&positions.get(coin)?.ticker===market.ticker){
    if(previous?.ticker!==market.ticker)scalpQuotes.set(coin,{ticker:market.ticker,at,expiresAt,up,down,market});
    return refreshBtcScalpBook();
  }
  if(coin==='BTC'&&previous?.ticker===market.ticker&&previous.isOrderBook)return;
  scalpQuotes.set(coin,{ticker:market.ticker,at,expiresAt,up,down,market});
  if(coin===selectedCoin)refreshScalpExit();
}
function refreshScalpExit(){
  const coin=selectedCoin,snapshot=scalpQuotes.get(coin),position=positions.get(coin),now=scalpNow(coin);
  if(!position||!snapshot?.market||snapshot.ticker!==position.ticker||now-snapshot.at>(snapshot.isOrderBook?btcScalpBookMaxAge:5000)||snapshot.at>now+2000||snapshot.expiresAt<=now)return;
  if(coin==='BTC'&&!snapshot.isOrderBook)return;
  const market=snapshot.market;
  const quotes={up:{ask:price(market,'yes_ask'),bid:snapshot.up},down:{ask:price(market,'no_ask'),bid:snapshot.down}};
  if(Object.values(quotes).every(q=>Number.isFinite(q.ask)&&q.ask>=q.bid&&q.ask<=100)){
    scalp(market,(snapshot.expiresAt-now)/1000,'mixed',false,quotes,undefined,scalpExitEvidence(coin,market.ticker));
    return true;
  }
}
function applyBtcStreamQuote(quote){
  const position=positions.get('BTC'),now=scalpNow();
  if(selectedCoin!=='BTC'||!quote||!Number.isFinite(quote.expiresAt)||quote.expiresAt<=now||
     !Number.isFinite(quote.receivedAt)||quote.receivedAt>now+2000||now-quote.receivedAt>btcScalpBookMaxAge||
     ![quote.yesBid,quote.noBid].every(bid=>Number.isFinite(bid)&&bid>0&&bid<100)||
     Math.round((quote.yesBid+quote.noBid)*100)>10000)return false;
  const active=position?.ticker===quote.ticker;
  if(!active&&btcEntryMarket?.ticker!==quote.ticker)return false;
  const previous=scalpQuotes.get('BTC');
  if(previous?.isOrderBook&&previous.ticker===quote.ticker&&previous.at>quote.receivedAt)return true;
  const market={ticker:quote.ticker,close_time:new Date(quote.expiresAt).toISOString(),
    yes_ask_dollars:((100-quote.noBid)/100).toFixed(4),no_ask_dollars:((100-quote.yesBid)/100).toFixed(4)};
  scalpQuotes.set('BTC',{ticker:quote.ticker,at:quote.receivedAt,expiresAt:quote.expiresAt,
    up:quote.yesBid,down:quote.noBid,market,isOrderBook:true,isStream:quote.source!=='REST'});
  if(active)refreshScalpExit();
  else evaluateBtcEntry();
  return true;
}
function invalidateBtcStream(){
  latestBtcStreamQuote=null;
  const previous=scalpQuotes.get('BTC');
  if(previous?.isStream){
    scalpQuotes.set('BTC',{...previous,at:0,isStream:false});
    if(selectedCoin==='BTC')showScalp('QUOTE STREAM INTERRUPTED · Reconnecting to Kalshi');
  }
}
async function refreshBtcScalpBook(){
  const position=positions.get('BTC');
  const ticker=position?.expiresAt>scalpNow()?position.ticker:btcEntryMarket?.ticker;
  if(document.hidden||selectedCoin!=='BTC'||!ticker||btcScalpBookPending)return;
  const active=position?.ticker===ticker;
  const previous=scalpQuotes.get('BTC');
  if(latestBtcStreamQuote?.ticker===ticker&&scalpNow()-latestBtcStreamQuote.receivedAt<=btcEntryQuoteMaxAge){
    if(previous?.isOrderBook&&previous.at>=latestBtcStreamQuote.receivedAt)return;
    if(applyBtcStreamQuote(latestBtcStreamQuote))return;
  }
  const expiresAt=active?position.expiresAt:Date.parse(btcEntryMarket.close_time);
  if(!Number.isFinite(expiresAt)||expiresAt<=scalpNow())return;
  btcScalpBookPending=true;
  const requestedAt=scalpNow();
  try{
    const response=await fetch('/api/data?mode=orderbook&live=1&ticker='+encodeURIComponent(ticker),
      {cache:'no-store',signal:AbortSignal.timeout(1500)});
    if(!response.ok)return;
    const data=await response.json(),now=scalpNow(),at=Math.min(Date.parse(data.fetched_at),requestedAt);
    const current=scalpQuotes.get('BTC');
    const currentPosition=positions.get('BTC');
    const currentTicker=currentPosition?.expiresAt>now?currentPosition.ticker:btcEntryMarket?.ticker;
    if(currentTicker!==ticker||
       !Number.isFinite(at)||at>now||now-at>(active?btcScalpBookMaxAge:btcEntryQuoteMaxAge)||expiresAt<=now||
       (current?.isOrderBook&&current.ticker===ticker&&at<=current.at))return;
    const book=data.orderbook?.orderbook_fp??data.orderbook;
    const yes=bestBid(book,'yes',0),no=bestBid(book,'no',0);
    if(!yes||!no||Math.round((yes.price+no.price)*10000)>10000)return;
    applyBtcStreamQuote({ticker,expiresAt,receivedAt:at,yesBid:Number((yes.price*100).toFixed(2)),
      noBid:Number((no.price*100).toFixed(2)),source:'REST'});
  }catch{}finally{btcScalpBookPending=false;}
}
// The shared-signal listener above updates sharedV8 before this listener runs.
window.addEventListener('banktrades:shared-signals',()=>{
  evaluateBtcEntry();
  refreshScalpExit();
});
setInterval(()=>{
 const position=positions.get(selectedCoin);
 if(position?.expiresAt<=scalpNow(selectedCoin)){
   showScalp('ROUND CLOSED · Waiting for the next '+selectedCoin+' call');
   return;
 }
 if(position&&!scalpQuoteStatus(position,scalpQuotes.get(selectedCoin)).fresh&&scalpLabel.textContent.includes('LIVE BID'))showScalp('QUOTES STALE · Waiting for Kalshi');
},1000);
const state=box.querySelector('#btcLockState'),facts=box.querySelector('#btcLockFacts');
const directions=new Map();
let pendingVersion;
const price=(m,k)=>m?.[k+'_dollars']!=null?Number((Number(m[k+'_dollars'])*100).toFixed(2)):m?.[k]!=null?Number(m[k]):NaN;
function waitForData(message){
  facts.textContent='';
  state.textContent='DATA WAIT · '+message;
  const position=positions.get('BTC');
  if(selectedCoin==='BTC'&&position&&scalpQuoteStatus(position,scalpQuotes.get('BTC')).fresh)return;
  showScalp(state.textContent);
}
async function evaluate(){
  const version=selectionVersion,coin=selectedCoin;
  if(pendingVersion===version)return;
  pendingVersion=version;
  try{
    const [markets,e]=await Promise.all([
      fetch('/api/data?mode=markets&live=1',{cache:'no-store',signal:AbortSignal.timeout(15000)})
        .then(r=>r.ok?r.json():null)
        .then(d=>Math.abs(scalpNow(coin)-Date.parse(d?.fetched_at))<30000
          ? d.results??[]:[]).catch(()=>[]),
      coin==='BTC'?window.__BANK_TRADES_BTC_EVIDENCE__
        :window.bankTradesSpotEvidence?.(coin,AbortSignal.timeout(10000)).catch(()=>null)
    ]);
    if(version!==selectionVersion)return;
    const marketFor=asset=>{const row=markets.find(x=>x.asset===asset);const at=Date.parse(row?.quote_received_at),now=scalpNow(asset);return row?.available&&now-at<=5000&&at<=now+2000?{...row.market,quote_received_at:row.quote_received_at}:null;};
    const btcMarket=marketFor('BTC');
    for(const [asset,bot] of bots){
      const market=marketFor(asset);
      bot.setMarket(market?.ticker?.startsWith('KX'+asset+'15M-')?market:null);
    }
    if(btcMarket)rememberBtcEntryMarket(btcMarket);
    if(coin!=='BTC')assess('BTC',btcMarket,window.__BANK_TRADES_BTC_EVIDENCE__,false);
    assess(coin,marketFor(coin),e,true,{allowBtcEntry:false});
  }finally{
    if(pendingVersion===version)pendingVersion=undefined;
  }
}
function rememberBtcEntryMarket(market){
  const now=scalpNow(),quoteAt=Date.parse(market.quote_received_at);
  if(!Number.isFinite(quoteAt)||quoteAt<=(Date.parse(btcEntryMarket?.quote_received_at)||0))return;
  if(Date.parse(market.close_time)<=now||!(Date.parse(market.open_time)<=now))return;
  const newRound=btcEntryMarket?.ticker!==market.ticker;
  btcEntryMarket=market;
  if(latestBtcStreamQuote?.ticker===market.ticker)applyBtcStreamQuote(latestBtcStreamQuote);
  evaluateBtcEntry();
  if(newRound)void refreshBtcDirection();
}
function btcDirectionFor(market){
  const shared=sharedV8.find(row=>row.asset==='BTC')?.tradingView;
  if(!btcEntryDirection||btcEntryDirection.ticker!==market?.ticker)return shared;
  if(shared?.ticker===market.ticker&&shared.enabled===btcEntryDirection.enabled&&
     shared.status==='FRESH'&&shared.candleCloseAt>(btcEntryDirection.candleCloseAt??0))return shared;
  return btcEntryDirection;
}
function evaluateBtcEntry(){
  if(selectedCoin!=='BTC'||document.hidden||!btcEntryMarket)return;
  const market=btcEntryMarket,now=scalpNow(),expiry=Date.parse(market.close_time);
  if(expiry<=now||positions.get('BTC')?.ticker===market.ticker)return;
  const direction=btcDirectionFor(market);
  if(!direction)return;
  const depth=scalpQuotes.get('BTC');
  if(!depth?.isOrderBook||depth.ticker!==market.ticker||depth.expiresAt!==expiry||now-depth.at>btcEntryQuoteMaxAge)return;
  assess('BTC',{...market,...depth.market,quote_received_at:new Date(depth.at).toISOString(),
    yes_bid_dollars:(depth.up/100).toFixed(4),no_bid_dollars:(depth.down/100).toFixed(4)
  },window.__BANK_TRADES_BTC_EVIDENCE__,true,{feed:direction,entryOnly:true});
}
async function refreshBtcDirection(){
  const market=btcEntryMarket;
  if(!market||selectedCoin!=='BTC'||document.hidden||btcDirectionPending||
     positions.get('BTC')?.ticker===market.ticker||Date.parse(market.close_time)<=scalpNow())return;
  btcDirectionPending=true;
  try{
    const params=new URLSearchParams({ticker:market.ticker,open:Date.parse(market.open_time),close:Date.parse(market.close_time)});
    const response=await fetch('/.netlify/functions/scalper-btc-direction?'+params,
      {cache:'no-store',signal:AbortSignal.timeout(2500)});
    if(!response.ok)return;
    const direction=await response.json();
    if(direction.ticker!==btcEntryMarket?.ticker||typeof direction.enabled!=='boolean')return;
    btcEntryDirection=direction;
    evaluateBtcEntry();
  }catch{}finally{btcDirectionPending=false;}
}
function refreshBtcEntryInputs(){
  if(selectedCoin!=='BTC'||document.hidden)return;
  void refreshBtcDirection();
  if(btcListingPending||scalpNow()-Date.parse(btcEntryMarket?.quote_received_at)<1250)return;
  btcListingPending=true;
  fetch('/api/data?mode=markets&live=1&asset=BTC',{cache:'no-store',signal:AbortSignal.timeout(2500)})
    .then(response=>response.ok?response.json():null)
    .then(data=>receiveScalpListing(data?.results?.find(row=>row.asset==='BTC')))
    .catch(()=>{}).finally(()=>{btcListingPending=false;});
}
function assess(coin,market,e,visible,{feed,allowBtcEntry=true,entryOnly=false}={}){
  const unavailable=message=>{if(visible)waitForData(message)};
  if(!market?.ticker?.startsWith('KX'+coin+'15M-'))return unavailable('Kalshi '+coin+' 15-minute contract unavailable');
  // Refresh the called contract's bid even when spot entry evidence is unavailable.
  const quoteAt=Date.parse(market.quote_received_at),quoteExpiry=Date.parse(market.close_time||market.expires_at);
  const upBid=price(market,'yes_bid'),downBid=price(market,'no_bid');
  const useBook=coin==='BTC'&&scalpQuotes.get(coin)?.isOrderBook&&scalpQuotes.get(coin).ticker===market.ticker;
  if(!useBook&&quoteAt>=(scalpQuotes.get(coin)?.at??0)&&scalpNow(coin)-quoteAt<=5000&&quoteExpiry>quoteAt&&quoteExpiry-quoteAt<=900000&&[upBid,downBid].every(value=>Number.isFinite(value)&&value>=0&&value<=100)){
    scalpQuotes.set(coin,{ticker:market.ticker,at:quoteAt,expiresAt:quoteExpiry,up:upBid,down:downBid,market});
  }
  const now=scalpNow(coin),closeLeft=(Date.parse(market.close_time)-now)/1000;
  const expiry=Date.parse(market.expires_at),left=(expiry-now)/1000;
  const ya=price(market,'yes_ask'),yb=upBid,na=price(market,'no_ask'),nb=downBid;
  const validMarket=left>0&&left<=900&&ya>=yb&&na>=nb&&[ya,yb,na,nb].every(Number.isFinite);
  const callable=closeLeft>0&&closeLeft<=900&&[ya,yb,na,nb].every(value=>value>0&&value<100);
  const quotes={up:{ask:ya,bid:yb},down:{ask:na,bid:nb}};
  if(entryOnly&&coin==='BTC'&&feed?.enabled){
    if(validMarket&&callable)scalp(market,closeLeft,'mixed',false,quotes,feed);
    else unavailable('Invalid '+coin+' market or quotes');
    return;
  }
  if(!e||!Number.isFinite(e.at)||!Number.isFinite(e.candleAt)||now-e.at>90000||now-e.candleAt>180000||e.at>now||e.candleAt>e.at)return unavailable(coin+' spot candle evidence unavailable or stale');
  if(!validMarket)return unavailable('Invalid '+coin+' market or quotes');
  const diff=e.bull-e.bear,side=diff>=3?'up':diff<=-3?'down':'mixed',ask=side==='up'?ya:na,bid=side==='up'?yb:nb,spread=Math.max(ya-yb,na-nb);
  const strong=side!=='mixed'&&e.direction===side&&Math.abs(diff)>=4&&spread<=3&&ask>=35&&ask<=80&&left>=180;
  latestScalpEvidence.set(coin,{ticker:market.ticker,direction:Math.abs(diff)>=4&&e.direction===side?side:'mixed',source:'spot',at:e.candleAt});
  if(visible){
    if(callable){
      if(coin==='BTC'&&positions.get(coin)?.ticker===market.ticker){refreshBtcScalpBook();refreshScalpExit();}
      else if(coin!=='BTC'||allowBtcEntry){
        const direction=coin==='BTC'?(feed??sharedV8.find(row=>row.asset==='BTC')?.tradingView):null;
        scalp(market,closeLeft,side,strong,quotes,direction,scalpExitEvidence(coin,market.ticker));
      }
    }else{
      showScalp('DATA WAIT · No open '+coin+' 15-minute contract with valid quotes');
    }
  }
  if(entryOnly)return;
  const quality=Math.max(0,Math.min(100,Math.round(35+Math.min(30,Math.abs(diff)*6)+Math.max(0,3-spread)*6+(left>=360?10:0))));
  const previous=directions.get(coin);
  const sameRound=previous?.ticker===market.ticker;
  const lastDirection=sameRound?previous.side:'mixed';
  const newCandle=!sameRound||e.candleAt>previous.candleAt;
  const confirmed=!strong?0:side!==lastDirection?1:previous.confirmed+Number(newCandle);
  const flipped=newCandle&&strong&&lastDirection!=='mixed'&&side!==lastDirection;
  directions.set(coin,{ticker:market.ticker,side,confirmed,candleAt:sameRound?Math.max(previous.candleAt,e.candleAt):e.candleAt});
  const label=flipped?'⚡ POSSIBLE FLIP '+side.toUpperCase():strong&&confirmed>=2?'🔐 '+side.toUpperCase()+' LOCK CANDIDATE':side!=='mixed'?'EARLY LEAN '+side.toUpperCase():'MIXED · NO LOCK';
  if(visible){
    state.textContent=label+' · '+Math.ceil(left/60)+' min remaining · '+(strong?'Spot/Kalshi evidence aligned':'Not enough independent agreement');
    facts.textContent='Evidence quality '+quality+'/100 · Bull '+e.bull+'/8 · Bear '+e.bear+'/8 · RSI '+Number(e.rsi).toFixed(1)+' · '+(side==='mixed'?'No direction':'Contract ask '+ask.toFixed(1)+'¢ / bid '+bid.toFixed(1)+'¢')+' · spread '+spread.toFixed(1)+'¢ · '+confirmed+' distinct confirming candles. Quality is a rule score, not win probability. Lock candidate ≠ settled win.';
  }
  if(coin==='BTC'){
    window.__BANK_TRADES_BTC_LOCK__={at:Date.now(),direction:side,lockCandidate:strong&&confirmed>=2,flipCandidate:flipped,secondsLeft:left,spread,ask,bid,quality,source:'BTC spot indicators and Kalshi quotes'};
    if(flipped){window.dispatchEvent(new CustomEvent('banktrades:btc-flip',{detail:window.__BANK_TRADES_BTC_LOCK__}))}
  }
}
waitForData('Checking '+selectedCoin+' market and spot feed');
window.addEventListener('banktrades:btc-analysis',evaluateBtcEntry);
botsFor('BTC');
refreshTitan();setInterval(refreshTitan,60000);
refreshV8Scoreboard();setInterval(refreshV8Scoreboard,60000);
refreshPredatorReport();setInterval(refreshPredatorReport,2000);
setInterval(()=>{if(!document.hidden){paintV8();paintSuperTracker();refreshSuperTracker();}},5000);
let btcQuoteStream,lastBtcStreamActivity;
function connectBtcQuoteStream(){
  btcQuoteStream?.close();
  lastBtcStreamActivity=performance.now();
  const stream=new EventSource('https://bank-trades-production.up.railway.app/btc-quotes');
  btcQuoteStream=stream;
  stream.addEventListener('quote',event=>{
    if(stream!==btcQuoteStream)return;
    try{
      const quote=JSON.parse(event.data),now=scalpNow();
      if(Number.isFinite(quote.receivedAt)&&quote.receivedAt<=now+2000&&now-quote.receivedAt<=btcScalpBookMaxAge){
        lastBtcStreamActivity=performance.now();
        window.dispatchEvent(new CustomEvent('banktrades:btc-orderbook-quote',{detail:quote}));
      }
      latestBtcStreamQuote=quote;
      applyBtcStreamQuote(quote);
    }catch{invalidateBtcStream();}
  });
  for(const name of ['unavailable','error']){
    stream.addEventListener(name,()=>{
      if(stream===btcQuoteStream){
        window.dispatchEvent(new CustomEvent('banktrades:btc-orderbook-quote',{detail:null}));
        invalidateBtcStream();
        refreshBtcScalpBook();
      }
    });
  }
}
function maintainBtcQuoteStream(){
  if(document.hidden)return;
  if(performance.now()-lastBtcStreamActivity>=4000){
    invalidateBtcStream();
    connectBtcQuoteStream();
  }
  refreshBtcScalpBook();
}
connectBtcQuoteStream();
setInterval(maintainBtcQuoteStream,400);
document.addEventListener('visibilitychange',maintainBtcQuoteStream);
window.addEventListener('pageshow',maintainBtcQuoteStream);
refreshBtcEntryInputs();
setInterval(refreshBtcEntryInputs,1000);
document.addEventListener('visibilitychange',refreshBtcEntryInputs);
window.addEventListener('pageshow',refreshBtcEntryInputs);
window.addEventListener('online',refreshBtcEntryInputs);
evaluate();
// Restore the canonical server call after page load and keep it synchronized across deploys.
void refreshSharedBtcCall();
setInterval(()=>{if(!document.hidden&&selectedCoin==='BTC'){evaluate();void refreshSharedBtcCall();}},5000);
setInterval(()=>{if(!document.hidden&&selectedCoin!=='BTC')evaluate()},30000);
})();
