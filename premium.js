(() => {
'use strict';
const $=id=>document.getElementById(id),assets=['BTC','ETH','SOL','XRP','DOGE','BNB','HYPE','ZEC'];
const history=new Map();let selected="BTC";let engineSignals=[];
let paperPositions=[];let paperBotRunning=false;
const paperPanel=document.getElementById('paperTradeSignalsTitle')?.closest('section');
const flipPanel=document.getElementById('btVerifiedAlertFeed')?.closest('.bt-command-grid');
if(paperPanel&&flipPanel&&paperPanel.nextElementSibling!==flipPanel)flipPanel.before(paperPanel);
function publishPaperScore(detail){
 window.dispatchEvent(new CustomEvent('banktrades:paper-score',{detail}));
}
async function refreshPaperPositions(){
 try{
  const response=await fetch('/.netlify/functions/kaibot-state',{cache:'no-store'});
  if(!response.ok){publishPaperScore(null);syncSignals();return;}
  const data=await response.json();
  paperPositions=Array.isArray(data?.ledger?.trades)?data.ledger.trades:[];
  paperBotRunning=!!data?.state?.running;
  const session=Number(data?.state?.paperPnlSessionStartedAt)||0;
  const closed=paperPositions.filter(t=>t&&Number(t.at)>=session&&['CLOSED','SETTLED'].includes(t.status)&&t.pnl!=null&&Number.isFinite(Number(t.pnl)));
  publishPaperScore(Array.isArray(data?.ledger?.trades)?{
   wins:closed.filter(t=>Number(t.pnl)>0).length,losses:closed.filter(t=>Number(t.pnl)<0).length,
   closed:closed.length,net:closed.reduce((sum,t)=>sum+Number(t.pnl),0)
  }:null);
  syncSignals();
 }catch{publishPaperScore(null);syncSignals();}
}

// Lightweight comic-style signal effects; respect reduced-motion settings.
const signalVisualState=new Map();
const signalFxStyle=document.createElement('style');
signalFxStyle.textContent=`
@keyframes btComicPop{0%{transform:scale(.96);filter:brightness(1.6)}45%{transform:scale(1.035)}100%{transform:scale(1);filter:brightness(1)}}
@keyframes btComicGlow{0%,100%{box-shadow:0 0 0 1px currentColor,0 0 12px rgba(255,255,255,.08)}50%{box-shadow:0 0 0 3px currentColor,0 0 22px currentColor}}
#premiumRows tr.bt-buy-up td:nth-child(4){color:#4ade80!important;border-radius:12px;border:2px solid #22c55e!important;text-shadow:0 1px 4px #052e16}
#premiumRows tr.bt-buy-down td:nth-child(4){color:#fda4af!important;border-radius:12px;border:2px solid #fb7185!important;text-shadow:0 1px 4px #450a0a}
#premiumRows tr.bt-signal-new td:nth-child(4){animation:btComicPop .55s cubic-bezier(.18,1.5,.38,1),btComicGlow 1.4s ease-in-out 2}
@media(prefers-reduced-motion:reduce){#premiumRows tr.bt-signal-new td:nth-child(4){animation:none}}
@media(min-width:900px){
 #premiumRows tr td{padding-top:4px!important;padding-bottom:4px!important;vertical-align:middle!important}
 #premiumRows tr td:nth-child(4){line-height:1.18!important}
 #premiumRows tr td.bt-compact-signal[data-compact="true"] small{display:none!important}
 #premiumRows tr td.bt-compact-signal[data-compact="true"] small:nth-of-type(1){display:none!important}
 #premiumRows tr td.bt-compact-signal{cursor:pointer}
 #premiumRows tr td.bt-compact-signal[data-compact="false"] small{display:block!important}
}

`;
document.head.appendChild(signalFxStyle);
const roundSeen=new Map();
let latestPositionQuotes=[],latestPositionQuoteAt=0;
const manualPeaks=new Map();
const callKey='banktrades:signal-positions:v2';
let savedCalls={};try{savedCalls=JSON.parse(localStorage.getItem(callKey)||'{}')}catch{}
const simulatedCalls=new Map(Object.entries(savedCalls));
function saveCalls(){try{localStorage.setItem(callKey,JSON.stringify(Object.fromEntries(simulatedCalls)))}catch{}}
function positionAdvice(p,m,quoteAt,sig){
 const side=String(p.side).toLowerCase(),entry=Number(p.entry),qty=Number(p.qty)||1,fees=Number(p.fees)||0;
 if(!['up','down'].includes(side)||!Number.isFinite(entry)||entry<=0||entry>=100)return {action:'INVALID POSITION',reason:'Verify entry details.'};
 if(m?.ticker!==p.ticker||Date.now()>=expiry(m))return {action:side.toUpperCase()+' · CONTRACT ENDED / CHANGED',reason:'Verify settlement on Kalshi. No current exit valuation.'};
 const bid=price(m,side==='up'?'yes_bid':'no_bid'),ask=price(m,side==='up'?'yes_ask':'no_ask');
 if(!Number.isFinite(quoteAt)||Date.now()-quoteAt<0||Date.now()-quoteAt>15000||![bid,ask].every(Number.isFinite)||bid<0||ask>100||ask<bid)return {action:side.toUpperCase()+' · QUOTE UNAVAILABLE',reason:'Fresh matching bid required; no exit estimate.'};
 p.peak=Math.max(Number(p.peak)||entry,bid);
 const pnl=(bid-entry)*qty/100-fees,roi=(bid-entry)/entry,peakGain=(p.peak-entry)/entry;
 const trail=peakGain>=.30?.10:peakGain>=.15?.07:peakGain>=.05?.035:null;
 const reversal=sig?.ticker===p.ticker&&sig.action===(side==='up'?'BUY DOWN':'BUY UP');
 const trailing=trail!==null&&(p.peak-bid)/p.peak>=trail;
 const ending=expiry(m)-Date.now()<=30000;
 const exit=roi<=-.12||trailing||reversal||ending;
 const action=exit?(pnl>0?'CASH OUT':'SELL FAST'):'HOLD';
 const reason=roi<=-.12?'Loss threshold reached':trailing?'Profit pulled back from peak':reversal?'Opposite entry signal':ending?'Contract nearing expiry':'Monitoring profit and reversal';
 return {action:side.toUpperCase()+' · '+action,reason:reason+' · Entry '+entry.toFixed(1)+'% · Sell bid '+bid.toFixed(1)+'% · P/L '+(pnl>=0?'+':'−')+'$'+Math.abs(pnl).toFixed(2)+' · Gross return '+(roi*100).toFixed(1)+'% · '+qty+' contract(s) · fees included $'+fees.toFixed(2)+'. Estimated at bid; no order executed.',pnl,roi,bid,exit};
}
window.bankPositionAdvice=positionAdvice;
function rememberEntryCalls(signals){
 for(const sig of signals){
  if(!['BUY UP','BUY DOWN'].includes(sig?.action))continue;
  const m=latestPositionQuotes.find(x=>x.asset===sig.asset)?.market;
  if(!m?.ticker||sig.ticker!==m.ticker||Date.now()-latestPositionQuoteAt>10000||expiry(m)<=Date.now())continue;
  const side=sig.action==='BUY UP'?'up':'down',key=sig.asset+':'+side,prior=simulatedCalls.get(key);
  if(prior?.ticker===m.ticker)continue;
  const entry=price(m,side==='up'?'yes_ask':'no_ask');
  if(!Number.isFinite(entry)||entry<=0||entry>=100)continue;
  simulatedCalls.set(key,{ticker:m.ticker,side,entry,peak:entry,qty:1,fees:0,at:Date.now()});
 }
 saveCalls();
}
function hypotheticalAdvice(asset,sig){
 const m=latestPositionQuotes.find(x=>x.asset===asset)?.market;
 const advice=['up','down'].map(side=>simulatedCalls.get(asset+':'+side)).filter(p=>p?.ticker===m?.ticker).map(p=>positionAdvice(p,m,latestPositionQuoteAt,sig));
 saveCalls();
 if(!advice.length)return null;
 return {action:advice.map(x=>x.action).join(' | '),reason:advice.map(x=>x.action+' · '+x.reason).join(' | ')};
}
function manualPositionAdvice(asset){
 let p;try{p=JSON.parse(localStorage.getItem('banktrades:manual-positions:v1')||'{}')[asset]}catch{}
 if(!p)return null;
 const key=asset+':'+p.ticker+':'+p.at;p.peak=manualPeaks.get(key)||p.entry;
 const advice=positionAdvice(p,latestPositionQuotes.find(x=>x.asset===asset)?.market,latestPositionQuoteAt,engineSignals.find(x=>x.asset===asset));
 manualPeaks.set(key,p.peak);return advice;
}
// Large in-page visual alerts. Only works while the dashboard page is active.
let screenAlertsEnabled=true;
try{screenAlertsEnabled=localStorage.getItem('banktrades:screen-alerts-enabled')!=='false';}catch{}
const seenScreenAlerts=new Set();
function showScreenAlert(asset,kind,label,ticker,isTest=false){
 if((!screenAlertsEnabled&&!isTest)||document.hidden)return;
 const key=[asset,kind,ticker].join('|');
 if(!isTest){if(seenScreenAlerts.has(key))return;seenScreenAlerts.add(key);if(seenScreenAlerts.size>150)seenScreenAlerts.clear();}
 let overlay=document.getElementById('bankScreenAlert');
 if(!overlay){
  const style=document.createElement('style');
  style.textContent=`@keyframes bankAlertPulse{0%,100%{filter:brightness(1)}50%{filter:brightness(1.6)}}@keyframes bankSideSlide{from{transform:translateX(110%)}to{transform:translateX(0)}}#bankScreenAlert{position:fixed;right:8px;top:18%;width:min(300px,75vw);z-index:2147483647;pointer-events:none;color:white;font-family:system-ui,sans-serif}#bankScreenAlert .bank-flash{display:none}#bankScreenAlert .bank-box{pointer-events:auto;border:4px solid #fff;border-radius:20px;padding:13px 12px;background:#111b27;box-shadow:0 5px 22px #0009;animation:bankSideSlide .35s ease-out,bankAlertPulse .6s ease-in-out 3}#bankScreenAlert .bank-head{font-size:clamp(17px,4vw,24px);font-weight:1000;text-shadow:2px 2px #000}#bankScreenAlert .bank-detail{font-size:12px!important;line-height:1.3}#bankScreenAlert button{font-size:12px;font-weight:900;padding:7px 13px;border:0;border-radius:10px;cursor:pointer}@media(prefers-reduced-motion:reduce){#bankScreenAlert .bank-box{animation:none}}`;
  document.head.append(style);
  overlay=document.createElement('div');overlay.id='bankScreenAlert';overlay.setAttribute('role','status');overlay.setAttribute('aria-live','polite');
  overlay.innerHTML='<div class="bank-flash"></div><div class="bank-box"><div class="bank-head"></div><p class="bank-detail" style="font-size:clamp(18px,3vw,27px)"></p><p style="font-size:14px">Signal guidance only · no order placed · verify live Kalshi price</p><button type="button">DISMISS</button></div>';
  overlay.querySelector('button').addEventListener('click',()=>{clearTimeout(overlay._autoDismissTimer);overlay.remove();});
 }
 document.body.append(overlay);
 const color=kind==='sell'||kind==='stay'?'#ed2929':kind==='down'?'#16a34a':kind==='up'?'#16a34a':kind==='hold'?'#a78bfa':'#eab308';
 overlay.querySelector('.bank-flash').style.background=color;
 overlay.querySelector('.bank-box').style.borderColor=color;
 overlay.querySelector('.bank-head').textContent=asset+' · 15-MIN KALSHI · '+(kind==='sell'?'🚨 SELL / EXIT':kind==='down'?'🟢 BUY DOWN':kind==='up'?'🟢 BUY UP':kind==='hold'?'🟣 HOLD · REVIEW':kind==='stay'?'🔴 STAY OUT':kind==='near'?'🟡 NEAR ENTRY':'🟡 DEMO / WAIT');
 overlay.querySelector('.bank-detail').textContent=(isTest?'DEMO ONLY · NO REAL TRADE · ':'')+label;
 clearTimeout(overlay._autoDismissTimer);
 overlay._autoDismissTimer=setTimeout(()=>{if(overlay.isConnected)overlay.remove();},15000);
 // Non-modal toast: do not steal keyboard focus from the trading dashboard.
}
const voicedMarketStatuses=new Set();
function evaluateLiveVoiceAlerts(){
 if(document.hidden||Date.now()-latestPositionQuoteAt>10000)return;
 for(const tr of document.querySelectorAll('#premiumRows tr')){
  const asset=tr.dataset.asset,ticker=roundSeen.get(asset)?.ticker;
  const label=tr.children[3]?.textContent||'';
  if(!ticker)continue;
  let action=null;
  if(/SELL FAST|CASH OUT|TAKE PROFITS|EXIT ALERT/.test(label))action=/CASH OUT|TAKE PROFITS/.test(label)?'CASH OUT':'SELL FAST';
  else if(/POSSIBLE FLIP/.test(label))action='POSSIBLE FLIP';
  else if(/BUY UP/.test(label))action='BUY UP';
  else if(/BUY DOWN/.test(label))action='BUY DOWN';
  if(!action)continue;
  const key=[asset,ticker,action].join('|');
  if(voicedMarketStatuses.has(key))continue;
  voicedMarketStatuses.add(key);if(voicedMarketStatuses.size>200)voicedMarketStatuses.clear();
  window.dispatchEvent(new CustomEvent('banktrades:live-voice-alert',{detail:{asset,ticker,action}}));
 }
}
function evaluateScreenAlerts(){
 if(!screenAlertsEnabled||document.hidden)return;
 for(const tr of document.querySelectorAll('#premiumRows tr')){
  const asset=tr.dataset.asset,label=tr.children[3]?.textContent||'';
  const ticker=roundSeen.get(asset)?.ticker;
  if(!ticker)continue;
  const signal=engineSignals.find(x=>x.asset===asset&&x.ticker===ticker);
  // Read the final qualified action, not explanatory text such as
  // "MOMENTUM CALLED BUY DOWN · BLOCKED" or non-actionable RESEARCH.
  const action=signal?.action;
  const manual=manualPositionAdvice(asset);
  const hypothetical=hypotheticalAdvice(asset,signal);
  const trackedExit=manual||hypothetical;
  const exitText=trackedExit?.action||'';
  const isExit=/SELL FAST|CASH OUT|TAKE PROFITS|SELL\b|EXIT ALERT/.test(exitText);
  const isHoldReview=/HOLD TILL END · REVIEW/.test(exitText);
  const filters=signal?.entryDiagnostics?.filters;
  const failures=filters&&typeof filters==='object'?Object.values(filters).filter(v=>v===false).length:null;
  const quoteFresh=Number.isFinite(latestPositionQuoteAt)&&Date.now()-latestPositionQuoteAt>=0&&Date.now()-latestPositionQuoteAt<10000&&latestPositionQuotes.some(x=>x.asset===asset&&x.market?.ticker===ticker);
  const near=!isExit&&!isHoldReview&&action==='WAIT'&&quoteFresh&&failures===1&&signal?.entryGate?.rawAction!=='BUY UP'&&signal?.entryGate?.rawAction!=='BUY DOWN';
  const kind=isExit?'sell':isHoldReview?'hold':action==='BUY UP'?'up':action==='BUY DOWN'?'down':action==='SELL FAST'?'sell':near?'near':'stay';
  if(kind){
   const message=(isExit||isHoldReview)?exitText+' · '+(trackedExit.reason||'Tracked position review'):
    kind==='up'?'Qualified paper signal: BUY UP':kind==='down'?'Qualified paper signal: BUY DOWN':kind==='near'?'NEAR ENTRY · One check remains blocked; WATCH ONLY, do not buy':'STAY OUT · No qualified entry; tracking forecast only';
   showScreenAlert(asset,kind,message,ticker);
  }
 }
}
document.addEventListener('DOMContentLoaded',()=>{
 const button=document.getElementById('enablePush');if(!button)return;
 const style=document.createElement('style');
 style.textContent=`
 .bank-signal-toolbar{flex-wrap:wrap;gap:6px}
 .bank-signal-toolbar #enablePush,.bank-signal-toolbar #bankTestScreenAlerts,.bank-signal-toolbar button{padding:5px 7px!important;min-height:28px;font-size:11px!important;white-space:nowrap}
 #enablePush[data-screen-alerts="on"]{background:#facc15!important;color:#171717!important;border:1px solid #fff176!important;font-weight:900!important}
 #bankResearchSignalNotice{margin-top:6px;font-size:11px;color:#fde68a}
 #bankResearchSignalNotice summary{cursor:pointer}
 `;
 document.head.append(style);
 button.parentElement.classList.add('bank-signal-toolbar');
 const testButton=document.createElement('button');
 testButton.type='button';testButton.id='bankTestScreenAlerts';
 testButton.textContent='Test';
 testButton.title='Test the screen alert with a simulated entry';
 testButton.setAttribute('aria-label',testButton.title);
 button.insertAdjacentElement('afterend',testButton);
 const researchNotice=document.createElement('details');
 researchNotice.id='bankResearchSignalNotice';
 const summary=document.createElement('summary');
 summary.textContent='Signal & alert guide';
 const explanation=document.createElement('p');
 explanation.textContent='R: UP and R: DOWN are research forecasts. Wait for a qualified BUY UP or BUY DOWN alert. Alert tests simulate entry and exit without placing orders.';
 researchNotice.append(summary,explanation);
 document.getElementById('liveTerminal')?.append(researchNotice);
 let nextTest='buy';
 testButton.addEventListener('click',()=>{
  if(document.hidden)return;
  const kind=nextTest;nextTest=kind==='buy'?'sell':'buy';
  showScreenAlert('BTC',kind==='buy'?'up':'sell',kind==='buy'?'DEMO BUY UP — GREEN SCREEN TEST':'DEMO SELL FAST — RED SCREEN TEST','demo',true);
  testButton.title=kind==='buy'?'Test the simulated exit alert':'Test the simulated entry alert';
  testButton.setAttribute('aria-label',testButton.title);
 });
 const paint=()=>{
  button.dataset.screenAlerts=screenAlertsEnabled?'on':'off';
  button.setAttribute('aria-pressed',String(screenAlertsEnabled));
  button.textContent=screenAlertsEnabled?'Alerts on':'Alerts off';
  button.title=screenAlertsEnabled?'Green entry / red exit screen alerts ON while dashboard is open. Background push not configured.':'Turn on green entry / red exit screen alerts while dashboard is open.';
 };
 button.addEventListener('click',()=>{
  screenAlertsEnabled=!screenAlertsEnabled;
  try{localStorage.setItem('banktrades:screen-alerts-enabled',String(screenAlertsEnabled));}catch{}
  if(!screenAlertsEnabled)document.getElementById('bankScreenAlert')?.remove();
  paint();
  if(screenAlertsEnabled)evaluateScreenAlerts();
 });
 paint();
});
if(!document.getElementById('btFlipPulseStyle')){const style=document.createElement('style');style.id='btFlipPulseStyle';style.textContent='@keyframes btFlipPulse{0%,100%{transform:scale(1);filter:brightness(1)}50%{transform:scale(1.07);filter:brightness(1.9)}}';document.head.append(style);}
const flipWatchHistory=new Map();
function flipWatchFor(asset,sig,ticker){
 const call=sig?.roundCall;
 if(!ticker||call?.ticker!==ticker||!['UP','DOWN'].includes(call.direction)||
    !Number.isFinite(call.asOf)||Date.now()-call.asOf>90000)return null;
 const prev=flipWatchHistory.get(asset);
 const direction=call.direction;
 const changed=prev&&prev.ticker===ticker&&prev.direction!==direction&&call.basis==='observed same-round momentum'&&prev.observed;
 const flippedAt=changed?Date.now():prev?.ticker===ticker?prev.flippedAt:0;
 flipWatchHistory.set(asset,{ticker,direction,flippedAt,observed:call.basis==='observed same-round momentum'});
 return {direction,recentFlip:!!flippedAt&&Date.now()-flippedAt<60000,observed:call.basis==='observed same-round momentum'};
}
let lockedBtcCall;
function btcRoundDirection(market,feed,now){
 const close=Date.parse(market?.close_time||'');
 if(!market?.ticker||!(close>now))return 'WAIT';
 if(lockedBtcCall?.ticker===market.ticker)return lockedBtcCall.direction;
 const remaining=close-feed?.candleCloseAt;
 const age=now-feed?.candleCloseAt;
 if(feed?.ticker===market.ticker&&feed.status==='FRESH'&&age>=0&&age<=20000&&
    remaining>=420000&&remaining<=840000&&['UP','DOWN'].includes(feed.direction)){
  lockedBtcCall={ticker:market.ticker,direction:feed.direction};
  return lockedBtcCall.direction;
 }
 return close-now<420000?'NO EARLY CALL':'WAIT';
}
function syncSignals(){
 document.querySelectorAll('#premiumRows tr').forEach(tr=>{
  const sig=engineSignals.find(x=>x.asset===tr.dataset.asset),cell=tr.children[3];
  if(!cell)return;
  const advice=manualPositionAdvice(tr.dataset.asset);
  const hypothetical=hypotheticalAdvice(tr.dataset.asset,sig);
  const action=sig?.action||'WAIT';
  const assetKey=tr.dataset.asset;
  const priorVisual=signalVisualState.get(assetKey);
  const signalIdentity=(sig?.ticker||roundSeen.get(assetKey)?.ticker||'')+'|'+action;
  tr.classList.toggle('bt-buy-up',action==='BUY UP');
  tr.classList.toggle('bt-buy-down',action==='BUY DOWN');
  if((action==='BUY UP'||action==='BUY DOWN')&&priorVisual!==undefined&&priorVisual!==signalIdentity){
   tr.classList.remove('bt-signal-new');
   void tr.offsetWidth;
   tr.classList.add('bt-signal-new');
  }else if(action!=='BUY UP'&&action!=='BUY DOWN')tr.classList.remove('bt-signal-new');
  signalVisualState.set(assetKey,signalIdentity);

  const ticker=roundSeen.get(tr.dataset.asset)?.ticker;
  const position=paperPositions.find(t=>t.asset===tr.dataset.asset&&t.ticker===ticker);
  // Live signals remain independent recommendations; paper executions are contextual only.
  if(position){
   const side=String(position.side||'').toUpperCase(),status=String(position.status||'').toUpperCase();
   const paper=status==='OPEN'?'📋 PAPER HOLD '+side:status==='CLOSED'?'📋 PAPER EXIT '+side:status==='SETTLED'?'📋 PAPER SETTLED '+side:'📋 PAPER '+status;
   tr.title=paper+' · '+ticker+' · entry '+position.ask+'¢'+(Number.isFinite(Number(position.pnl))?' · P/L $'+Number(position.pnl).toFixed(2):'')+' · Not a real-money order';
  }
  const currentTrades=paperPositions.filter(t=>t.asset===tr.dataset.asset&&t.ticker===ticker);
  const entryCount=currentTrades.length;
  if(entryCount){tr.title=(tr.title||'')+' · '+entryCount+' paper entr'+(entryCount===1?'y':'ies')+' this round';}
  const round=roundSeen.get(tr.dataset.asset);
  if(round&&sig?.roundAssessment?.ticker===round.ticker)tr.title='Round '+round.ticker+' evaluated '+new Date(sig.roundAssessment.evaluatedAt).toLocaleTimeString();

  const why=String(sig?.reason||window.__BANK_TRADES_SHARED_ERROR__||'Signal endpoint has not returned a result');
  const unavailable=!sig||/unavailable|timeout|failed|stale|no verified active contract/i.test(why);
  const sampleIssue=/collecting scheduled samples/i.test(why);
  const quoteIssue=/missing, stale, illiquid or invalid quotes/i.test(why);
  cell.textContent=action==='BUY UP'?'🟢 BUY UP · SIGNAL':action==='BUY DOWN'?'🔴 BUY DOWN · SIGNAL':action==='SELL FAST'?'🚨 SELL FAST · SIGNAL':action==='HOLD'?'🟡 HOLD · SIGNAL':unavailable?'⚠️ SIGNAL DATA ERROR':sampleIssue?'⏳ WAIT · COLLECTING DATA':quoteIssue?'⚠️ NO VALID ENTRY QUOTE':'⏳ WAIT · NO QUALIFIED ENTRY';
  // Display only fresh, matching Kalshi ask quotes as entry percentages.
  // A directional round call or flip watch is NOT an executable BUY signal.
  const liveMarket=latestPositionQuotes.find(x=>x.asset===assetKey)?.market;
  const quoteFresh=Number.isFinite(latestPositionQuoteAt)&&Date.now()-latestPositionQuoteAt>=0&&Date.now()-latestPositionQuoteAt<=10000;
  const sameContract=!!liveMarket?.ticker&&liveMarket.ticker===sig?.ticker&&expiry(liveMarket)>Date.now();
  const upAsk=price(liveMarket,'yes_ask'),downAsk=price(liveMarket,'no_ask');
  const upBid=price(liveMarket,'yes_bid'),downBid=price(liveMarket,'no_bid');
  const validSide=(ask,bid)=>Number.isFinite(ask)&&Number.isFinite(bid)&&ask>0&&ask<100&&bid>=0&&bid<=ask;
  const qualified=['BUY UP','BUY DOWN'].includes(action)&&quoteFresh&&sameContract;
  const selectedAsk=action==='BUY UP'?upAsk:downAsk;
  const selectedBid=action==='BUY UP'?upBid:downBid;
  if(['BUY UP','BUY DOWN'].includes(action)){
   if(qualified&&validSide(selectedAsk,selectedBid)){
    cell.textContent=(action==='BUY UP'?'🟢 ':'🔴 ')+action+' · LIVE ENTRY '+selectedAsk.toFixed(1)+'%';
    const note=document.createElement('small');note.style.cssText='display:block;font-size:11px;opacity:.85';
    note.textContent='Kalshi '+(action==='BUY UP'?'UP':'DOWN')+' ask · '+new Date(latestPositionQuoteAt).toLocaleTimeString()+' · indicative quote, not guaranteed fill';cell.append(note);
   }else cell.textContent='⚠️ WAIT · ENTRY QUOTE NOT VERIFIED';
  }else if(quoteFresh&&liveMarket?.ticker&&expiry(liveMarket)>Date.now()){
   const note=document.createElement('small');note.style.cssText='display:block;font-size:11px;opacity:.85';
   note.textContent='LIVE ASK · UP '+(validSide(upAsk,upBid)?upAsk.toFixed(1)+'%':'—')+' / DOWN '+(validSide(downAsk,downBid)?downAsk.toFixed(1)+'%':'—')+' · no qualified entry';cell.append(note);
  }
  for(const [label,tracked] of [['MANUALLY TRACKED POSITION',advice],['AUTO CALL · SIMULATED',hypothetical]]){
   if(!tracked)continue;
   const box=document.createElement('div');box.className='bt-position-alert';
   box.style.cssText='display:block;padding:8px;margin:6px 0;border:1px solid #64748b;border-radius:8px;white-space:normal;font-size:12px';
   const heading=document.createElement('b');heading.textContent=label+' · '+tracked.action;
   const detail=document.createElement('div');detail.textContent=tracked.reason;box.append(heading,detail);cell.append(box);
  }
  if(unavailable){const warning=document.createElement('small');warning.style.display='block';warning.textContent='⚠️ '+why.slice(0,95);cell.append(warning);cell.style.whiteSpace='normal';cell.style.overflowWrap='anywhere';}else{cell.style.whiteSpace='';cell.style.overflowWrap='';}
  // Independent BTC spot evidence is research context, never a trade authorization.
  if(tr.dataset.asset==='BTC'){
   const evidence=window.__BANK_TRADES_BTC_EVIDENCE__;
   const fresh=evidence&&Number.isFinite(evidence.at)&&Date.now()-evidence.at<90000&&Number.isFinite(evidence.candleAt)&&Date.now()-evidence.candleAt<180000;
   const dir=fresh?evidence.direction:'unavailable';
   const context=dir==='up'?'📈 BTC CHART: BULLISH':dir==='down'?'📉 BTC CHART: BEARISH':dir==='mixed'?'↔ BTC CHART: MIXED':'⚠️ BTC CHART: STALE';
   const detail=document.createElement('small');detail.style.display='block';detail.style.fontSize='10px';detail.style.marginTop='4px';detail.style.opacity='.8';
   detail.textContent=context+' · research only';cell.append(detail);
   if(fresh&&['up','down'].includes(dir)&&action==='WAIT'){
    const watch=document.createElement('small');watch.style.display='block';watch.style.fontSize='10px';watch.style.opacity='.8';
    watch.textContent='SPOT '+dir.toUpperCase()+' WATCH · no validated Kalshi entry';cell.append(watch);
   }
   if(fresh&&['up','down'].includes(dir)&&['BUY UP','BUY DOWN'].includes(action)&&dir!==(action==='BUY UP'?'up':'down')){
    cell.firstChild.textContent='⚠️ '+action+' · BTC CHART DISAGREES';
   }
  }
  cell.title=(sig?.reason||'Waiting for shared signal engine')+(ticker?' | Contract '+ticker:'')+' | Paper entries this round: '+entryCount+' | Multiple entries require a new qualified signal and an exited prior position';
  cell.className='premium-action'+(action==='BUY UP'?' up':action==='BUY DOWN'?' down':action==='SELL FAST'?' sell':action==='HOLD'?' hold':'');
  // Show the engine's actual directional BUY research call prominently while preserving the execution veto.
  // This is never an authorized order, and does not change sig.action or auto-trading.
  if(action==='WAIT'&&sig?.entryGate?.blockedByPerformance&&['BUY UP','BUY DOWN'].includes(sig.entryGate.rawAction)&&!unavailable){
   const researchBuy=sig.entryGate.rawAction;
   const label=cell.firstChild;
   if(label&&label.nodeType===3)label.textContent=(researchBuy==='BUY UP'?'🟢 ':'🔴 ')+researchBuy+' · RESEARCH ONLY';
   cell.style.borderLeft='4px solid '+(researchBuy==='BUY UP'?'#22c55e':'#ef4444');
   cell.style.background='rgba(234,179,8,.10)';
   cell.style.fontWeight='700';
   const caution=document.createElement('small');
   caution.style.display='block';caution.style.fontSize='11px';caution.style.marginTop='4px';
   caution.textContent='⛔ EXECUTION BLOCKED · NOT AN ORDER OR VERIFIED ENTRY';
   cell.append(caution);
  }
  if(sig?.entryGate?.blockedByPerformance){
   const gate=document.createElement('small');
   gate.style.display='block';gate.style.fontSize='10px';gate.style.marginTop='4px';
   gate.textContent='MOMENTUM CALLED '+sig.entryGate.rawAction+
    ' · BLOCKED BY PAPER PERFORMANCE: '+(sig.entryGate.validation||'unverified edge')+
    ' · no order signal';
   cell.append(gate);
  }else if(action==='WAIT'&&sig?.entryGate?.rawAction==='WAIT'&&sig?.reason){
   const gate=document.createElement('small');
   gate.style.display='block';gate.style.fontSize='10px';gate.style.marginTop='4px';
   gate.textContent='ENTRY ENGINE WAIT · '+sig.reason;
   cell.append(gate);
  }
  // High-contrast directional BUY callout; only for actual qualified engine actions.
  if(action==='BUY UP'||action==='BUY DOWN'){
   const label=cell.firstChild;
   if(label&&label.nodeType===3)label.textContent=(action==='BUY UP'?'🟢 BUY UP':'🔴 BUY DOWN')+' · QUALIFIED PAPER SIGNAL';
   cell.style.borderLeft='4px solid '+(action==='BUY UP'?'#22c55e':'#ef4444');
   cell.style.background=action==='BUY UP'?'rgba(34,197,94,.12)':'rgba(239,68,68,.12)';
   cell.style.fontWeight='700';
  }else{
   cell.style.borderLeft='';
   cell.style.background='';
   cell.style.fontWeight='';
  }
  // Surface the actual entry rejection instead of a generic WAIT.
  const diag=sig?.entryDiagnostics;
  if(action==='WAIT'&&diag?.filters){
   const failed=Object.entries(diag.filters).filter(([,passed])=>passed===false).map(([name])=>name);
   const detail=document.createElement('small');
   detail.style.display='block';detail.style.fontSize='10px';detail.style.marginTop='4px';detail.style.opacity='.95';
   detail.textContent='ENTRY CHECK · '+(diag.direction||'?')+' '+(Number.isFinite(diag.askCents)?diag.askCents+'¢':'')+
    ' · '+(failed.length?'BLOCKED: '+failed.join(', '):'review pending')+
    (Number.isFinite(diag.agreement)?' · agreement '+Math.round(diag.agreement*100)+'%':'')+
    (Number.isFinite(diag.reversals)?' · reversals '+diag.reversals:'');
   cell.append(detail);
  }
  // Price-window watch uses current Kalshi quotes, never a fabricated fill or model signal.
  if(liveMarket?.ticker===ticker&&Date.now()-latestPositionQuoteAt<10000){
   const windows=[];
   for(const [side,askKey,bidKey] of [['UP','yes_ask','yes_bid'],['DOWN','no_ask','no_bid']]){
    const ask=price(liveMarket,askKey),bid=price(liveMarket,bidKey);
    if(Number.isFinite(ask)&&ask>=40&&ask<=60&&Number.isFinite(bid)&&bid>=0&&bid<=ask){
     windows.push(side+' '+ask.toFixed(0)+'¢ ask');
    }
   }
   if(windows.length){
    const watch=document.createElement('small');
    watch.style.display='block';watch.style.fontSize='10px';watch.style.marginTop='4px';watch.style.opacity='.9';
    watch.textContent='ENTRY CANDIDATE · '+windows.join(' / ')+' · watch only, not a qualified BUY';
    cell.append(watch);
   }
  }
  // Read-only per-market live quote tracker. Never infer fills or predictive certainty.
  const tracker=document.createElement('small');
  tracker.style.display='block';tracker.style.fontSize='10px';tracker.style.marginTop='4px';
  const age=Date.now()-latestPositionQuoteAt;
  if(liveMarket?.ticker===ticker&&Number.isFinite(age)&&age>=0&&age<15000){
   const yb=price(liveMarket,'yes_bid'),ya=price(liveMarket,'yes_ask');
   const nb=price(liveMarket,'no_bid'),na=price(liveMarket,'no_ask');
   const remaining=(expiry(liveMarket)-Date.now())/1000;
   const fmt=v=>Number.isFinite(v)?v.toFixed(0)+'¢':'—';
   tracker.textContent='LIVE TRACKER · UP '+fmt(yb)+'/'+fmt(ya)+
    ' · DOWN '+fmt(nb)+'/'+fmt(na)+
    ' (bid/ask) · spread '+(Number.isFinite(ya-yb)?(ya-yb).toFixed(1)+'¢':'—')+
    ' · '+(Number.isFinite(remaining)?Math.max(0,Math.ceil(remaining/60))+'m left':'expiry unknown')+
    ' · quote age '+Math.ceil(age/1000)+'s';
  }else{
   tracker.textContent='LIVE TRACKER · STALE / NO MATCHING CONTRACT · do not trade from this quote';
  }
  cell.append(tracker);
  // Big, instantly readable decision badge above all technical diagnostics.
  // Never color a blocked momentum observation as an approved BUY.
  const decision=action==='BUY UP'?'BUY UP':action==='BUY DOWN'?'BUY DOWN':action==='SELL FAST'?'SELL FAST':action==='HOLD'?'HOLD':'WAIT';
  const color=decision==='BUY UP'?'#22c55e':decision==='BUY DOWN'||decision==='SELL FAST'?'#ef4444':decision==='HOLD'?'#a78bfa':'#facc15';
  const badge=document.createElement('div');
  badge.style.cssText='display:inline-block;padding:4px 9px;margin:1px 0 3px;border:2px solid '+color+';border-radius:9px;background:'+color+'20;color:'+color+';font-size:clamp(12px,1.1vw,16px);font-weight:900;letter-spacing:.2px;box-shadow:0 0 8px '+color+'44';
  const forecast=sig?.roundCall;
  const forecastFresh=decision==='WAIT'&&forecast?.ticker===ticker&&Number.isFinite(forecast.asOf)&&Date.now()-forecast.asOf>=0&&Date.now()-forecast.asOf<90000&&['UP','DOWN'].includes(forecast.direction);
  badge.textContent=forecastFresh?tr.dataset.asset+' · '+(forecast.direction==='UP'?'▲ UP BIAS':'▼ DOWN BIAS')+' · FORECAST ONLY':(decision==='BUY UP'?'🟢 ':decision==='BUY DOWN'?'🔴 ':decision==='SELL FAST'?'🚨 ':decision==='HOLD'?'🟣 ':'🟡 ')+tr.dataset.asset+' · '+decision;
  if(forecastFresh){badge.title='Directional forecast only. Actual entry remains blocked until qualified; no order placed.';badge.style.borderColor='#38bdf8';badge.style.color='#7dd3fc';}
  const isBtc = tr.dataset.asset === 'BTC';
  if(isBtc){
   const direction = btcRoundDirection(liveMarket,sig?.tradingView,Date.now());
   const official = document.createElement('strong');
   official.style.cssText = 'display:block;font-size:16px;margin-bottom:4px;color:' +
    (direction === 'UP' ? '#4ade80' : direction === 'DOWN' ? '#ff718a' : '#facc15');
   official.textContent = 'BTC · TRADINGVIEW 1s · ' + direction;
   const guidance=advice?.action.match(/^(UP|DOWN) · (HOLD|CASH OUT|SELL FAST|QUOTE UNAVAILABLE)$/);
   badge.textContent=guidance?'TRACKED · '+(guidance[2]==='CASH OUT'?'TAKE PROFIT':guidance[2])+' '+guidance[1]:'ENTRY · '+decision;
   badge.title = '';
   badge.style.borderColor = color;
   badge.style.color = color;
   cell.prepend(official, badge);
  }else{
   cell.prepend(badge);
  }
  const receivedAt=sig?.timing?.quoteReceivedAt;
  if(sig?.ticker===ticker&&Number.isFinite(receivedAt)){
   const quoteAge=Math.max(0,Math.floor((Date.now()-receivedAt)/1000));
   const freshness=document.createElement('small');
   freshness.textContent=' · Quote received '+quoteAge+'s ago';
   freshness.title='Age since server receipt. Exchange event latency is unavailable.';
   badge.after(freshness);
  }
  const flip=flipWatchFor(tr.dataset.asset,sig,ticker);
  if(flip){
   const icon=document.createElement('span');
   const hue=flip.direction==='UP'?'#4ade80':'#fb7185';
   icon.style.cssText='display:inline-block;margin-left:6px;padding:4px 7px;border-radius:8px;border:2px solid '+hue+';color:'+hue+';font-size:13px;font-weight:900;white-space:nowrap;box-shadow:0 0 9px '+hue+'66';
   icon.textContent=(flip.recentFlip?'⚡ FLIP DETECTED ':'👀 FLIP WATCH ')+(flip.direction==='UP'?'▲ UP':'▼ DOWN');
   if(flip.recentFlip&&tr.dataset.animatedFlip!==ticker+':'+flip.direction){tr.dataset.animatedFlip=ticker+':'+flip.direction;icon.style.animation='btFlipPulse .7s ease-in-out 3';icon.setAttribute('aria-live','polite');}
   icon.title=(flip.recentFlip?'Observed momentum reversed this round. ':'Current directional watch; not necessarily a reversal. ')+(flip.observed?'Observed price momentum.':'Quote-implied direction only.')+' Not a verified entry.';
   badge.after(icon);
  }
  // Arcade action tiles are visual labels only; they never place orders.
  const arcade=document.createElement('div');
  arcade.className='bt-arcade-actions';
  const makeTile=(label,type,description)=>{
   const tile=document.createElement('div');tile.className='bt-arcade-tile bt-arcade-'+type;
   const heading=document.createElement('strong');heading.textContent=label;
   const subtitle=document.createElement('small');subtitle.textContent=description;
   tile.append(heading,subtitle);arcade.append(tile);
   return tile;
  };
  const tracked=advice||hypothetical;
  const exitAction=String(tracked?.action||'').toUpperCase();
  if(flip&&!isBtc)makeTile(flip.recentFlip?'⚡ FLIP '+flip.direction:'👀 FLIP WATCH '+flip.direction,'flip',flip.recentFlip?'Momentum reversal observed':'Direction watch · not an entry');
  if(tracked){
   if(/SELL FAST|SELL|EXIT/.test(exitAction))makeTile('🚨 SELL FAST','sell','Position exit guidance');
   else if(/CASH OUT|TAKE PROFITS/.test(exitAction))makeTile('💰 CASH OUT','profit','Position profit guidance');
   else if(/HOLD/.test(exitAction))makeTile('🛡️ HOLD','hold','Tracked position guidance');
  }
  if(arcade.children.length)cell.append(arcade);
  // Small research-direction chip stays visible beside WAIT in compact mode.
  // This is observed momentum research, NOT an approved buy signal.
  const researchChip=sig?.researchDirection;
  const researchFresh=researchChip?.mode==='SHADOW_ONLY'&&researchChip.roundTicker===ticker&&
    Number.isFinite(researchChip.asOf)&&Date.now()-researchChip.asOf>=0&&Date.now()-researchChip.asOf<90000;
  if(!isBtc&&decision==='WAIT'&&researchFresh&&['UP','DOWN'].includes(researchChip.direction)){
   const direction=researchChip.direction;
   const chip=document.createElement('span');
   const hue=direction==='UP'?'#4ade80':'#fb7185';
   chip.style.cssText='display:inline-block;vertical-align:middle;margin-left:7px;padding:3px 7px;border-radius:8px;border:1px solid '+hue+';color:'+hue+';font-size:11px;font-weight:800;white-space:nowrap';
   chip.textContent=direction==='UP'?'↗ WATCH BUY UP':'↘ WATCH BUY DOWN';
   chip.title='Research watch candidate based on observed momentum. NOT a qualified BUY signal or automatic order.';
   badge.after(chip);
  }
  const original=Array.from(cell.childNodes).find(n=>n.nodeType===3&&n.textContent.trim());
  if(original)original.textContent='';
  // Compact desktop rows: show the action and one live tracker line by default.
  // Preserve every diagnostic in the hover tooltip and allow click-to-expand.
  cell.classList.add('bt-compact-signal');
  cell.dataset.compact='true';
  cell.onclick=()=>{cell.dataset.compact=cell.dataset.compact==='true'?'false':'true';};
  // Display separate research context without converting it into an actionable signal.
  const research=sig?.researchDirection;
  if(research?.mode==='SHADOW_ONLY'&&research.roundTicker===ticker&&
     Number.isFinite(research.asOf)&&Date.now()-research.asOf>=0&&Date.now()-research.asOf<90000&&
     ['UP','DOWN'].includes(research.direction)){
   const note=document.createElement('small');
   note.style.display='block';note.style.fontSize='10px';note.style.marginTop='4px';note.style.opacity='.8';
   note.textContent='RESEARCH '+research.direction+' · 40–60¢ ENTRY / 70–100¢ EXIT STUDY · not a trade alert';
   cell.append(note);
  }
  if(sig?.forecast&&sig.forecast.direction){
   const forecast=sig.forecast,side=forecast.direction,details=side==='UP'?forecast.up:forecast.down;
   if(details){
    cell.title=(sig.reason||'')+' | '+forecast.method+' | '+side+' ask '+details.askCents+' cents | Max payout gain $'+details.maxProfitPerContract.toFixed(2)+'; max stake loss $'+details.maxLossPerContract.toFixed(2)+' per contract before fees';
    if(action==='WAIT'){ const label=cell.firstChild; if(label&&label.nodeType===3)label.textContent='⏳ WAIT · NO QUALIFIED ENTRY'; }
   }
  }
 });
 evaluateScreenAlerts();
 evaluateLiveVoiceAlerts();
}
window.addEventListener('banktrades:shared-signals',event=>{engineSignals=Array.isArray(event.detail)?event.detail:[];syncSignals();const s=engineSignals.find(x=>x.asset===selected);if(s)$('premiumAI').textContent=selected+' · '+s.action+' · '+s.reason;});
window.addEventListener('banktrades:signals',event=>{const incoming=Array.isArray(event.detail)?event.detail:[];if(incoming.some(x=>x?.roundAssessment||x?.forecast||x?.position))engineSignals=incoming;else if(!engineSignals.length)engineSignals=incoming;syncSignals();const panel=$('premiumAI');if(!panel)return;const sig=engineSignals.find(s=>s.asset===selected);if(!sig){panel.textContent=selected+' · Waiting for a verified signal evaluation.';return}const action=(sig.action||'WAIT').replace('BUY YES','BUY UP').replace('BUY NO','BUY DOWN');panel.textContent=selected+' · '+action+' · '+(sig.reason||'No reason provided')+(sig.action==='WAIT'?'':' · EXPERIMENTAL — not a calibrated win probability');});
window.addEventListener('banktrades:select',event=>{const asset=event.detail;if(!assets.includes(asset))return;selected=asset;const title=$('premiumChartTitle');if(title)title.textContent=asset+' contract mid-price · browser session';document.querySelectorAll('#premiumRows tr').forEach(row=>row.classList.toggle('selected-market',row.dataset.asset===asset));const sig=engineSignals.find(row=>row.asset===asset);const ai=$('premiumAI');if(ai)ai.textContent=sig?asset+' · '+(sig.action||'WAIT').replace('BUY YES','BUY UP').replace('BUY NO','BUY DOWN')+' · '+(sig.reason||'No reason provided'):asset+' · Waiting for signal evaluation.';chart();});
function price(m,k){if(!m)return NaN;return m[k+'_dollars']!=null?Number(m[k+'_dollars'])*100:m[k]!=null?Number(m[k]):NaN}
function expiry(m){for(const k of ['expires_at','expected_expiration_time','expiration_time','close_time']){const t=Date.parse(m?.[k]||'');if(Number.isFinite(t))return t}return NaN}
function cell(tr,v){const td=document.createElement('td');td.textContent=v;tr.append(td);return td}
function chart(){
 const c=$('premiumChart');if(!c||c.dataset.candles==='true')return;
 const rect=c.getBoundingClientRect(),w=Math.max(200,rect.width),h=Math.max(160,rect.height),dpr=Math.min(devicePixelRatio||1,2);
 c.width=w*dpr;c.height=h*dpr;const ctx=c.getContext('2d');ctx.scale(dpr,dpr);ctx.clearRect(0,0,w,h);
 ctx.strokeStyle='#283748';ctx.lineWidth=1;
 for(let i=1;i<5;i++){ctx.beginPath();ctx.moveTo(0,h*i/5);ctx.lineTo(w,h*i/5);ctx.stroke()}
 const pts=history.get(selected)||[];if(pts.length<2){ctx.fillStyle='#9fa9b7';ctx.font='12px system-ui';ctx.fillText('Waiting for fresh '+selected+' samples…',14,24);return}
 const values=pts.map(x=>x.v),lo=Math.min(...values)-0.5,hi=Math.max(...values)+0.5;
 ctx.strokeStyle='#37e1a3';ctx.lineWidth=2.4;ctx.beginPath();
 pts.forEach((p,i)=>{const x=i*w/(pts.length-1),y=h-12-(p.v-lo)/(hi-lo)*(h-25);i?ctx.lineTo(x,y):ctx.moveTo(x,y)});ctx.stroke();
 ctx.fillStyle='#f5c455';ctx.font='bold 12px system-ui';ctx.fillText(pts[pts.length-1].v.toFixed(2)+'¢',12,20);
}
// Foreground-only fast paper exit alerts; does not mutate the server ledger or place orders.
const exitAlerted=new Map();
const paperExitState=new Map();
function monitorPaperExits(results,age){
 if(!paperBotRunning||!Number.isFinite(age)||age<0||age>10000)return;
 const now=Date.now();
 for(const t of paperPositions.filter(x=>x.status==='OPEN')){
  const m=results.find(x=>x.asset===t.asset)?.market;
  if(!m||m.ticker!==t.ticker)continue;
  const bid=price(m,t.side==='up'?'yes_bid':'no_bid');
  const ask=price(m,t.side==='up'?'yes_ask':'no_ask');
  const entry=Number(t.ask);
  if(!Number.isFinite(bid)||!Number.isFinite(ask)||!Number.isFinite(entry)||entry<=0||bid<=0||ask<bid||ask-bid>5)continue;
  const roi=(bid-entry)/entry;
  const prior=paperExitState.get(t.id)||{peak:bid};
  const peak=Math.max(prior.peak,bid);
  paperExitState.set(t.id,{peak,at:now});
  const drawdown=peak>0?(bid-peak)/peak:0;
  // Adaptive paper-only trail: protect smaller observed gains while giving stronger moves room.
  const peakGain=(peak-entry)/entry;
  const trail=peakGain>=.30?.10:peakGain>=.15?.07:peakGain>=.05?.035:null;
  const reason=roi<=-.12?'STOP LOSS':trail!==null&&drawdown<=-trail?'TRAILING EXIT':null;
  if(!reason)continue;
  const key=t.id+':'+reason;
  if(now-(exitAlerted.get(key)||0)<60000)continue;
  exitAlerted.set(key,now);
  const message='PAPER EXIT ALERT · '+t.asset+' '+String(t.side).toUpperCase()+' · '+reason+' · bid '+bid.toFixed(1)+'¢ · estimated '+(roi*100).toFixed(1)+'% before fees. NOT EXECUTED.';
  const panel=$('premiumAI');if(panel)panel.textContent=message;
  window.dispatchEvent(new CustomEvent('banktrades:paper-exit-alert',{detail:{id:t.id,asset:t.asset,ticker:t.ticker,reason,bid,roi,at:now,executed:false}}));
 }
 if(exitAlerted.size>500)exitAlerted.clear();
 if(paperExitState.size>500)paperExitState.clear();
}
let crossCoinActions=new Map();
function renderContractAction(tile, action){
 const tracked=crossCoinActions.get(tile.dataset.ticker);
 const side=tracked?(tracked.direction>0?'UP':'DOWN'):tile.dataset.side;
 action.textContent=tracked?tracked.label:side?side+' WATCH':'EVEN';
 action.style.color=side==='UP'?'#4ade80':side==='DOWN'?'#fb7185':'';
}
window.addEventListener('banktrades:cross-coin-action', ({detail})=>{
 crossCoinActions=new Map(detail.map(action=>[action.ticker,action]));
 for(const tile of $('premiumStrip').querySelectorAll('[data-ticker]')){
  renderContractAction(tile,tile.querySelector('[data-contract-action]'));
 }
});
let fetching=false,lastFetch=0,failures=0;
async function update(){
 if(fetching||document.hidden||Date.now()-lastFetch<(failures?5000:2500))return;fetching=true;lastFetch=Date.now();
 try{
 const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),12000);
 let r;
 try{
  // One batched browser request avoids spawning eight overlapping Netlify
  // function invocations on every repaint. The backend still isolates failures
  // per asset, so one slow market cannot hide fresh BTC quotes.
  r=await fetch('/api/data?mode=markets&live=1',{cache:'no-store',signal:controller.signal});
 }finally{clearTimeout(timeout)}
 if(!r.ok)throw Error('Feed HTTP '+r.status);
 const d=await r.json(),age=Date.now()-Date.parse(d.fetched_at);
 if(!Array.isArray(d.results)||!Number.isFinite(age)||age>90000||age< -15000)throw Error('Stale or invalid feed');
 const unavailable=d.results.filter(x=>x.available===false);if(unavailable.length===d.results.length)throw Error('All Kalshi upstream requests failed: '+unavailable.slice(0,2).map(x=>x.error||'unknown').join('; '));
 latestPositionQuotes=d.results;latestPositionQuoteAt=Date.parse(d.fetched_at);
 try { monitorPaperExits(d.results,age); } catch (error) { console.warn('Paper monitoring error',error); }
 const table=$('premiumRows');
 if(!table.querySelector('tr[data-asset]'))table.replaceChildren();
 $('premiumStrip').replaceChildren();
 let open=0;
 const contracts=[];
 const now=Date.now();

 for(const asset of assets){
  const row=d.results.find(x=>x.asset===asset),m=row?.market;
  const ya=price(m,'yes_ask'),na=price(m,'no_ask'),yb=price(m,'yes_bid'),nb=price(m,'no_bid');
  const valid=m&&[ya,na,yb,nb].every(value=>Number.isFinite(value)&&value>=0&&value<=100)&&ya>=yb&&na>=nb&&ya>0&&na>0;
  const until=expiry(m)-Date.now(),active=Number.isFinite(until)&&until>0,remaining=!Number.isFinite(until)?'UNKNOWN':until<=0?'ENDED':Math.ceil(until/60000)+'m';
  if(m?.ticker&&active){const previous=roundSeen.get(asset);if(!previous||previous.ticker!==m.ticker){roundSeen.set(asset,{ticker:m.ticker,firstSeen:Date.now()});}}
  let tr=table.querySelector('tr[data-asset="'+asset+'"]');
  if(!tr){
  tr=document.createElement('tr');tr.dataset.asset=asset;tr.classList.toggle('selected-market',asset===selected);tr.tabIndex=0;tr.setAttribute('aria-label','Show '+asset+' quote chart');const select=()=>{selected=asset;window.dispatchEvent(new CustomEvent('banktrades:select',{detail:asset}));document.querySelectorAll('#premiumRows tr').forEach(x=>x.classList.toggle('selected-market',x===tr));$('premiumChartTitle').textContent=asset+' contract mid-price · browser session';const sig=engineSignals.find(x=>x.asset===asset);$('premiumAI').textContent=sig?asset+' · '+(sig.action||'WAIT').replace('BUY YES','BUY UP').replace('BUY NO','BUY DOWN')+' · '+(sig.reason||'No reason provided'):asset+' · Waiting for signal evaluation.';chart()};tr.addEventListener('click',select);tr.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();select()}});cell(tr,asset);cell(tr,valid?ya.toFixed(1)+'¢':'—');cell(tr,valid?na.toFixed(1)+'¢':'—');
  const state=cell(tr,valid&&active?(ya<=na?'↑ UP WATCH':'↓ DOWN WATCH'):valid?'CHECK ROUND':'NO QUOTE');state.className='premium-action';state.title='Directional quote watch, not a filled order or guaranteed profit';
  cell(tr,m?remaining:'—');table.append(tr);
  }
  tr.children[1].textContent=valid?ya.toFixed(1)+'¢':'—';
  tr.children[2].textContent=valid?na.toFixed(1)+'¢':'—';
  tr.children[4].textContent=m?remaining:'—';
  if(valid&&active){open++;const series=history.get(asset)||[];if(series.length&&series[series.length-1].ticker!==m.ticker)series.length=0;series.push({v:(ya+yb)/2,ticker:m.ticker});if(series.length>100)series.shift();history.set(asset,series)}
  {
   const close=Date.parse(m?.close_time);
   const received=Date.parse(row?.quote_received_at);
   const fresh=now-received<=5000&&received<=now+2000;
   const live=fresh&&valid&&m.ticker&&close>now&&close<=now+900000;
   if(live)contracts.push({asset,ticker:m.ticker,close,strike:Number(m.floor_strike)||null,yesBid:yb,yesAsk:ya,noBid:nb,noAsk:na});
   const tile=document.createElement('div');tile.className='premium-tile';
   const label=document.createElement('small');label.textContent=asset+' · 15M KALSHI LIVE BIDS';
   const value=document.createElement('b');value.textContent=live?(yb<nb?'DOWN '+nb.toFixed(1)+'%':'UP '+yb.toFixed(1)+'%'):'—';
   const meta=document.createElement('small');meta.textContent=live?Math.ceil((close-now)/60000)+'m':fresh?'Market unavailable':'Quotes stale';
   const down=document.createElement('small');down.textContent=live?(yb<nb?'UP '+yb.toFixed(1)+'%':'DOWN '+nb.toFixed(1)+'%'):'Waiting for live Kalshi quotes';
   const action=document.createElement('strong');
   action.dataset.contractAction='';
   action.style.display='block';
   if(live){
    tile.dataset.ticker=m.ticker;
    tile.dataset.side=yb>nb?'UP':nb>yb?'DOWN':'';
    renderContractAction(tile,action);
    setTimeout(()=>{
     if(!tile.isConnected)return;
     delete tile.dataset.ticker;
     action.textContent='';
     value.textContent='—';
     down.textContent='Waiting for live Kalshi quotes';
     meta.textContent=Date.now()>=close?'Round ended':'Quotes stale';
    },Math.max(0,Math.min(close,received+5000)-Date.now()));
   }
   tile.append(label,action,value,down,meta);$('premiumStrip').append(tile);
  }
 }
 window.dispatchEvent(new CustomEvent('banktrades:premium-contracts',{detail:{contracts,fetched:latestPositionQuoteAt}}));
 $('premiumHealth').textContent='● '+open+' VERIFIED FEEDS';$('premiumHealth').className='pill green';
 if(!engineSignals.length)$('premiumAI').textContent='Quotes refreshed '+new Date().toLocaleTimeString()+' · Waiting for signal evaluation.';
 failures=0;try { rememberEntryCalls(engineSignals); syncSignals(); } catch (error) { console.warn('Signal presentation error',error); } try { chart(); } catch (error) { console.warn('Chart presentation error',error); }const header=document.getElementById('health');if(header){header.textContent='● '+open+' MARKET QUOTES LOADED';header.className='pill green';}
 }catch(e){failures++;$('premiumHealth').textContent='● FEED UNAVAILABLE';$('premiumHealth').className='pill red';$('premiumAI').textContent='No signal: '+e.message;const tbody=$('premiumRows');if(tbody){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=5;td.textContent='Kalshi market request failed: '+String(e.message||e)+' · retrying';tr.append(td);tbody.replaceChildren(tr)}const strip=$('premiumStrip');if(strip)strip.textContent='Kalshi feed unavailable: '+String(e.message||e)}
 finally{fetching=false}
}
let signalFetchBusy=false,signalLastFetch=0;
async function refreshSharedSignalTable(){
 if(signalFetchBusy||document.hidden||Date.now()-signalLastFetch<1000)return;
 signalFetchBusy=true;signalLastFetch=Date.now();
 try{
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),10000);
  let response;try{response=await fetch('/.netlify/functions/shared-signals',{cache:'no-store',signal:controller.signal});}finally{clearTimeout(timeout)}
  if(!response.ok)throw Error('Shared signals HTTP '+response.status);
  const payload=await response.json(),ts=Date.parse(payload.fetched_at);
  if(!Array.isArray(payload.results)||!Number.isFinite(ts)||Math.abs(Date.now()-ts)>90000)throw Error('Shared signals response invalid or stale');
  engineSignals=assets.map(asset=>payload.results.find(x=>x.asset===asset)||{asset,action:'WAIT',reason:'No signal returned for '+asset});
  rememberEntryCalls(engineSignals);
  // Notify Learning Lab from the actual server response, not the unrelated quote UI event.
  window.dispatchEvent(new CustomEvent('banktrades:shared-signals',{detail:engineSignals}));
  window.__BANK_TRADES_SHARED_ERROR__=null;
  syncSignals();
  const chosen=engineSignals.find(x=>x.asset===selected),panel=$('premiumAI');
  if(panel&&chosen)panel.textContent=selected+' · '+chosen.action+' · '+(chosen.reason||'No explanation provided');
 }catch(error){
  window.__BANK_TRADES_SHARED_ERROR__=String(error.message||error);
  engineSignals=assets.map(asset=>({asset,action:'WAIT',reason:'Shared signals fetch failed: '+window.__BANK_TRADES_SHARED_ERROR__}));
  window.dispatchEvent(new CustomEvent('banktrades:shared-signals',{detail:engineSignals}));
  syncSignals();
  const panel=$('premiumAI');if(panel)panel.textContent='Signal service error: '+window.__BANK_TRADES_SHARED_ERROR__;
 }finally{signalFetchBusy=false}
}
window.addEventListener('resize',chart);
// Health badge must reflect actual displayed, recently fetched quotes, not an initialization placeholder.
function reconcileHealth(){
 const badge=$('premiumHealth'),rows=$('premiumRows');
 if(!badge||!rows)return;
 const count=[...rows.querySelectorAll('tr')].filter(tr=>tr.children.length===5&&tr.children[1]?.textContent!=='—'&&tr.children[2]?.textContent!=='—'&&tr.children[4]?.textContent!=='ENDED').length;
 const age=Date.now()-lastFetch;
 if(count>0&&failures===0&&age<30000){badge.textContent='● '+count+' QUOTE FEEDS';badge.className='pill green';}
 else if(failures>0){badge.textContent='● FEED ERROR · RETRYING';badge.className='pill red';}
 else if(age>30000){badge.textContent='● QUOTES STALE';badge.className='pill red';}
 else{badge.textContent='● LOADING QUOTES';badge.className='pill';}
}
function setDeskText(element, text){
 if(element.textContent!==text)element.textContent=text;
}
function mountBtcLiveCharts(desk){
 const charts=['Live window chart','BTCUSD · 5-second candles'].map(title=>{
  const panel=document.createElement('section');
  panel.className='card btc-round-card';
  const heading=document.createElement('h3');
  heading.textContent=title;
  const canvas=document.createElement('canvas');
  canvas.width=640;
  canvas.height=320;
  canvas.style.cssText='width:100%;height:auto;display:block;margin-top:10px;background:#151322;border-radius:8px';
  const status=document.createElement('small');
  panel.append(heading,canvas,status);
  return {panel,canvas,status};
 });
 const [round,fast]=charts;
 fast.panel.id='btcFiveSecondCandles';
 fast.panel.dataset.chartRole='coinbase-btc-5s';
 desk.append(round.panel,fast.panel);
 const candleStoreKey='banktrades:btc-usd-5s-candles:v1';
 const candles=[];
 let last=0;
 // Keep the rolling OHLC history across dashboard reloads and Netlify deployments.
 try{
  const saved=JSON.parse(localStorage.getItem(candleStoreKey)||'[]');
  if(Array.isArray(saved))for(const p of saved.slice(-180)){
   if(p&&Number.isFinite(p.t)&&Number.isFinite(p.open)&&Number.isFinite(p.high)&&Number.isFinite(p.low)&&Number.isFinite(p.close)&&p.high>=p.low&&p.open>0&&p.close>0){
    candles.push({t:p.t,open:p.open,high:p.high,low:p.low,close:p.close,volume:Number(p.volume)||0,synthetic:p.synthetic===true});
   }
  }
  if(candles.length)last=candles[candles.length-1].t+4999;
 }catch{}
 function persistCandles(){
  try{localStorage.setItem(candleStoreKey,JSON.stringify(candles.slice(-180)));}catch{}
 }
 const signalStoreKey='banktrades:btc-5s-chart-signals:v1';
 const signalEvents=[];
 let signalState={ticker:'',action:'',direction:'',observed:false};
 try{
  const saved=JSON.parse(localStorage.getItem(signalStoreKey)||'{}');
  if(Array.isArray(saved.events))signalEvents.push(...saved.events.filter(e=>e&&Number.isFinite(e.at)&&typeof e.label==='string'&&e.ticker!=='BTC-5S-CHART').slice(-500));
  if(saved.state&&typeof saved.state==='object')signalState=saved.state;
 }catch{}
 // Preserve each saved decision as an independent historical candle marker.
 // Older builds compacted this list to one event per Kalshi ticker, overwriting
 // BUY/FLIP/SELL history as new calls arrived.
 function persistSignalEvents(){
  try{localStorage.setItem(signalStoreKey,JSON.stringify({events:signalEvents.slice(-500),state:signalState}));}catch{}
 }
 function kalshiEntryPercent(ticker,direction,now=Date.now()){
  const row=latestPositionQuotes.find(item=>item.asset==='BTC'),market=row?.market;
  const age=now-latestPositionQuoteAt;
  if(!market||String(market.ticker||'')!==String(ticker||'')||!Number.isFinite(age)||age<0||age>5000||expiry(market)<=now)return NaN;
  const key=direction==='UP'?'yes_ask':direction==='DOWN'?'no_ask':'';
  if(!key)return NaN;
  const ask=price(market,key),bid=price(market,key==='yes_ask'?'yes_bid':'no_bid');
  return Number.isFinite(ask)&&Number.isFinite(bid)&&ask>0&&ask<=100&&bid>=0&&ask>=bid?ask:NaN;
 }
 function recordSignal(label,kind,at=Date.now(),ticker='',marketPercent=NaN){
  const candleAt=Math.floor(at/5000)*5000;
  const candle=candles.find(item=>item.t===candleAt)||candles.at(-1);
  const eventCandle=candle?.t??candleAt;
  const shownLabel=Number.isFinite(marketPercent)&&marketPercent>=0&&marketPercent<=100?label+' · '+marketPercent.toFixed(1)+'%':label;
  // Deduplicate only the same action on the same 5-second candle and round.
  // A later BUY, SELL, or FLIP on that round is a separate historical event.
  const existing=signalEvents.findIndex(e=>e&&e.ticker===ticker&&e.candleAt===eventCandle&&e.kind===kind);
  const next={at,candleAt:eventCandle,price:candle?.close??null,label:shownLabel,kind,ticker,marketPercent:Number.isFinite(marketPercent)?marketPercent:null};
  if(existing>=0)signalEvents[existing]=next;else signalEvents.push(next);
  signalEvents.sort((a,b)=>a.candleAt-b.candleAt||a.at-b.at);
  while(signalEvents.length>500)signalEvents.shift();
  persistSignalEvents();
 }
 function consumeBtcSignal(sig){
  if(!sig)return;
  const ticker=String(sig.ticker||sig.roundCall?.ticker||'');
  const action=String(sig.action||'').toUpperCase().replace('BUY YES','BUY UP').replace('BUY NO','BUY DOWN');
  if(ticker&&ticker===signalState.ticker&&action!==signalState.action){
   const quotePercent=action==='BUY UP'?kalshiEntryPercent(ticker,'UP'):action==='BUY DOWN'?kalshiEntryPercent(ticker,'DOWN'):signalState.action==='BUY UP'?price(latestPositionQuotes.find(row=>row.asset==='BTC'&&row.market?.ticker===ticker)?.market,'yes_bid'):signalState.action==='BUY DOWN'?price(latestPositionQuotes.find(row=>row.asset==='BTC'&&row.market?.ticker===ticker)?.market,'no_bid'):NaN;
   if(action==='BUY UP')recordSignal('BUY UP','buy-up',Date.now(),ticker,quotePercent);
   else if(action==='BUY DOWN')recordSignal('BUY DOWN','buy-down',Date.now(),ticker,quotePercent);
   else if(/^SELL|CASH OUT|TAKE PROFIT/.test(action))recordSignal('SELL','sell',Date.now(),ticker,quotePercent);
  }else if(ticker&&ticker!==signalState.ticker){
   const quotePercent=action==='BUY UP'?kalshiEntryPercent(ticker,'UP'):action==='BUY DOWN'?kalshiEntryPercent(ticker,'DOWN'):signalState.action==='BUY UP'?price(latestPositionQuotes.find(row=>row.asset==='BTC'&&row.market?.ticker===ticker)?.market,'yes_bid'):signalState.action==='BUY DOWN'?price(latestPositionQuotes.find(row=>row.asset==='BTC'&&row.market?.ticker===ticker)?.market,'no_bid'):NaN;
   if(action==='BUY UP')recordSignal('BUY UP','buy-up',Date.now(),ticker,quotePercent);
   else if(action==='BUY DOWN')recordSignal('BUY DOWN','buy-down',Date.now(),ticker,quotePercent);
   else if(/^SELL|CASH OUT|TAKE PROFIT/.test(action))recordSignal('SELL','sell',Date.now(),ticker,quotePercent);
  }
  const call=sig.roundCall;
  const direction=String(call?.direction||'').toUpperCase();
  const observed=call?.basis==='observed same-round momentum';
  if(ticker&&call?.ticker===ticker&&['UP','DOWN'].includes(direction)&&signalState.ticker===ticker&&
     signalState.direction&&signalState.direction!==direction&&observed&&signalState.observed){
   const flipAsk=kalshiEntryPercent(ticker,direction);
   recordSignal('FLIP → BUY '+direction,'flip',Date.now(),ticker,flipAsk);
  }
  signalState={ticker,action,direction:['UP','DOWN'].includes(direction)?direction:'',observed};
  persistSignalEvents();
 }
 const initialBtcSignal=engineSignals.find(item=>item.asset==='BTC');
 if(initialBtcSignal)consumeBtcSignal(initialBtcSignal);
 window.addEventListener('banktrades:shared-signals',event=>{
  const sig=Array.isArray(event.detail)?event.detail.find(item=>item.asset==='BTC'):null;
  consumeBtcSignal(sig);
 });
 window.addEventListener('banktrades:signals',event=>{
  const sig=Array.isArray(event.detail)?event.detail.find(item=>item.asset==='BTC'):null;
  consumeBtcSignal(sig);
 });

 // Independent BTC 5-second candle signal evaluator.
 // Signals are chart annotations only. They never submit orders.
 const candleSignalKey='banktrades:btc-5s-entry-state:v3';
 let candleSignalState={lastProcessed:0,ticker:'',position:'',entryPrice:0,against:0,lastActionAt:0};
 try{
  const saved=JSON.parse(localStorage.getItem(candleSignalKey)||'{}');
  if(saved&&typeof saved==='object')candleSignalState={...candleSignalState,...saved};
 }catch{}
 function persistCandleSignalState(){
  try{localStorage.setItem(candleSignalKey,JSON.stringify(candleSignalState));}catch{}
 }
 function emaLast(values,period){
  if(!values.length)return NaN;
  let value=values[0],alpha=2/(period+1);
  for(let i=1;i<values.length;i++)value+=alpha*(values[i]-value);
  return value;
 }
 function rsiLast(values,period=14){
  if(values.length<=period)return NaN;
  let gains=0,losses=0;
  for(let i=values.length-period;i<values.length;i++){
   const delta=values[i]-values[i-1];
   if(delta>0)gains+=delta;else losses-=delta;
  }
  if(losses===0)return gains===0?50:100;
  return 100-100/(1+(gains/period)/(losses/period));
 }
 function evaluateClosedBtcCandle(index=candles.length-2){
  if(index<25||index>=candles.length)return;
  const p=candles[index];
  if(!p||p.synthetic||p.t<=candleSignalState.lastProcessed)return;
  candleSignalState.lastProcessed=p.t;
  const market=latestPositionQuotes.find(row=>row.asset==='BTC')?.market;
  const ticker=String(market?.ticker||'');
  const open=Date.parse(market?.open_time||''),close=Date.parse(market?.close_time||'');
  const now=Date.now(),quoteAge=now-latestPositionQuoteAt;
  const contractFresh=!!ticker&&open<=p.t+5000&&close>p.t&&quoteAge>=0&&quoteAge<=10000;
  if(!contractFresh){persistCandleSignalState();return;}
  if(candleSignalState.ticker!==ticker){
   candleSignalState={lastProcessed:p.t,ticker,position:'',entryPrice:0,against:0,lastActionAt:0};
  }
  // Warm the 5-second BTC setup from recent real spot candles across the
  // round boundary; requiring 26 candles inside a fresh 15-minute contract
  // suppresses every early-round signal for more than two minutes.
  const real=candles.slice(0,index+1).filter(c=>!c.synthetic).slice(-60);
  if(real.length<22){persistCandleSignalState();return;}
  const closes=real.map(c=>c.close),ranges=real.map(c=>Math.max(.000001,c.high-c.low));
  const e9=emaLast(closes.slice(-30),9),e21=emaLast(closes.slice(-45),21),e50=emaLast(closes,50);
  const e9Prior=emaLast(closes.slice(-31,-1),9),e21Prior=emaLast(closes.slice(-46,-1),21);
  const rsi=rsiLast(closes,14);
  const tr=real.slice(-15).map((c,i,a)=>{
   const prev=i?a[i-1].close:c.open;
   return Math.max(c.high-c.low,Math.abs(c.high-prev),Math.abs(c.low-prev));
  });
  const atr=tr.reduce((a,b)=>a+b,0)/tr.length;
  const body=Math.abs(p.close-p.open),range=Math.max(.000001,p.high-p.low);
  const upper=p.high-Math.max(p.open,p.close),lower=Math.min(p.open,p.close)-p.low;
  const bullish=p.close>p.open,bearish=p.close<p.open;
  const prev=real.at(-2),prior=real.at(-3);
  const bullEngulf=bullish&&prev.close<prev.open&&p.open<=prev.close&&p.close>=prev.open;
  const bearEngulf=bearish&&prev.close>prev.open&&p.open>=prev.close&&p.close<=prev.open;
  const bullReject=lower>=Math.max(body*1.6,atr*.35)&&upper<=Math.max(body,atr*.45)&&p.close>p.low+range*.68;
  const bearReject=upper>=Math.max(body*1.6,atr*.35)&&lower<=Math.max(body,atr*.45)&&p.close<p.low+range*.32;
  const priorBars=real.slice(-13,-1);
  const priorHigh=Math.max(...priorBars.map(c=>c.high)),priorLow=Math.min(...priorBars.map(c=>c.low));
  const bullBreak=bullish&&p.close>priorHigh&&body/range>=.55;
  const bearBreak=bearish&&p.close<priorLow&&body/range>=.55;
  const bullFollow=bullish&&prev.close>prev.open&&p.close>prev.close&&p.close>p.open;
  const bearFollow=bearish&&prev.close<prev.open&&p.close<prev.close&&p.close<p.open;
  const recentVol=real.slice(-5).reduce((s,c)=>s+c.volume,0)/5;
  const baseVol=real.slice(-25,-5).reduce((s,c)=>s+c.volume,0)/20;
  const volumeOK=baseVol<=0||recentVol>=baseVol*.65;
  const upTrend=e9>e21&&e21>e50&&e9>e9Prior&&e21>=e21Prior&&p.close>e9;
  const downTrend=e9<e21&&e21<e50&&e9<e9Prior&&e21<=e21Prior&&p.close<e9;
  const upMomentum=closes.at(-1)-closes.at(-4)>Math.max(atr*.45,.01);
  const downMomentum=closes.at(-1)-closes.at(-4)<-Math.max(atr*.45,.01);
  const notExtendedUp=p.close-e9<=atr*1.35,notExtendedDown=e9-p.close<=atr*1.35;
  const upPattern=bullEngulf||bullReject||bullBreak||bullFollow;
  const downPattern=bearEngulf||bearReject||bearBreak||bearFollow;
  const upRSI=rsi>=51&&rsi<=76,downRSI=rsi<=49&&rsi>=24;
  const upScore=[upTrend,upMomentum,upPattern,upRSI,volumeOK,notExtendedUp].filter(Boolean).length;
  const downScore=[downTrend,downMomentum,downPattern,downRSI,volumeOK,notExtendedDown].filter(Boolean).length;
  // Require broad agreement; avoid buying a single candle pattern or a late,
  // stretched move. RSI extremes are excluded to reduce chase entries.
  // Require directional structure plus a confirmed candle trigger, but
  // don't demand every secondary filter simultaneously on a 5-second feed.
  // This avoids the previous all-filters conjunction suppressing valid calls.
  const upSetup=upScore>=4&&upPattern&&(upTrend||upMomentum)&&upRSI&&volumeOK&&notExtendedUp;
  const downSetup=downScore>=4&&downPattern&&(downTrend||downMomentum)&&downRSI&&volumeOK&&notExtendedDown;
  const remaining=close-(p.t+5000);
  const timeOK=remaining>25000;
  const stamp=p.t+4999;
  const next=upSetup&&!downSetup&&timeOK?'UP':downSetup&&!upSetup&&timeOK?'DOWN':'';
  if(candleSignalState.position){
   const old=candleSignalState.position;
   const against=(old==='UP'&&bearish&&p.close<e9)||(old==='DOWN'&&bullish&&p.close>e9);
   candleSignalState.against=against?(candleSignalState.against||0)+1:0;
   const opposite=old==='UP'?downSetup:upSetup;
   const exit=opposite||candleSignalState.against>=2;
   if(exit){
    const exitBid=old==='UP'?price(market,'yes_bid'):price(market,'no_bid');
    recordSignal(old==='UP'?'SELL UP':'SELL DOWN','sell',stamp,ticker,exitBid);
    candleSignalState.position='';candleSignalState.entryPrice=0;candleSignalState.against=0;
    if(next&&next!==old){
     const flipAsk=kalshiEntryPercent(ticker,next,stamp);
     recordSignal('FLIP → BUY '+next,'flip',stamp,ticker,flipAsk);
     candleSignalState.position=next;candleSignalState.entryPrice=p.close;candleSignalState.lastActionAt=stamp;
    }
   }
  }else if(next&&stamp-candleSignalState.lastActionAt>=10000){
   const entryAsk=kalshiEntryPercent(ticker,next,stamp);
   recordSignal('BUY '+next,'buy-'+next.toLowerCase(),stamp,ticker,entryAsk);
   candleSignalState.position=next;candleSignalState.entryPrice=p.close;
   candleSignalState.against=0;candleSignalState.lastActionAt=stamp;
  }
  persistCandleSignalState();
 }
 window.addEventListener('banktrades:btc-spot-tick',event=>{
  const {t,price,size}=event.detail||{};
  const volume=Number.isFinite(size)&&size>0?size:0;
  if(!Number.isFinite(t)||!Number.isFinite(price)||price<=0)return;
  const bucket=Math.floor(t/5000)*5000, current=candles.at(-1);
  if(current&&bucket<current.t)return;
  if(current?.t===bucket){
   current.synthetic=false;
   current.high=Math.max(current.high,price);
   current.low=Math.min(current.low,price);
   current.close=price;
   current.volume+=volume;
  }else{
   // Evaluate the last real candle before inserting any empty time buckets.
   if(current&&bucket>current.t)evaluateClosedBtcCandle(candles.length-1);
   // Keep the timeline continuous: an interval with no reported trades is a
   // flat, zero-volume candle at the last traded price, not a missing x slot.
   if(current&&bucket>current.t){
    for(let gap=current.t+5000;gap<bucket;gap+=5000){
     const close=candles.at(-1).close;
     candles.push({t:gap,open:close,high:close,low:close,close,volume:0,synthetic:true});
     if(candles.length>180)candles.shift();
    }
   }
   candles.push({t:bucket,open:price,high:price,low:price,close:price,volume});
   if(candles.length>180)candles.shift();
  }
  last=t;
  persistCandles();
 });
 function draw(chart,points,start,end,target,sticks){
  const c=chart.canvas.getContext('2d'),w=chart.canvas.width,h=chart.canvas.height;
  if(!c)return;
  c.clearRect(0,0,w,h);
  let statusText=!last?'Waiting for Coinbase BTC ticks':Date.now()-last>15000?'Coinbase BTC feed stale':points.length?'Coinbase BTC-USD · '+(sticks?'5-second OHLC · reported trade size':'Current Kalshi round'):'Waiting for current-round prices';
  if(!points.length){setDeskText(chart.status,statusText);return;}
  const values=points.flatMap(p=>[p.high,p.low]);
  if(Number.isFinite(target))values.push(target);
  const latest=points.at(-1);
  const recent=points.slice(-25);
  const moves=recent.slice(1).map((point,index)=>({delta:point.close-recent[index].close,seconds:(point.t-recent[index].t)/1000}));
  const rate=moves.length>=12?Math.sqrt(moves.reduce((sum,m)=>sum+m.delta*m.delta,0)/moves.reduce((sum,m)=>sum+m.seconds,0)):NaN;
  const width=!sticks&&latest.t<end?rate*Math.sqrt((end-latest.t)/1000):NaN;
  if(Number.isFinite(width))values.push(latest.close-width,latest.close+width);
  const lo=Math.min(...values),hi=Math.max(...values),pad=Math.max(1,(hi-lo)*.08);
  const x=t=>16+(t-start)/Math.max(5000,end-start)*(w-100);
  const y=v=>h-18-(v-lo+pad)/(hi-lo+2*pad)*(h-36);
  c.font='15px monospace';
  for(let i=0;i<=3;i++){
   const t=start+(end-start)*i/3;
   c.fillStyle='#b699cc';
   c.fillText(sticks?new Date(t).toLocaleTimeString('en-US',{timeZone:'America/Los_Angeles',hour:'numeric',minute:'2-digit'}):i*5+'m',x(t),h-3);
  }
  for(let i=0;i<=3;i++){
   const v=lo+(hi-lo)*i/3;
   c.fillStyle='#294158';c.fillRect(16,y(v),w-100,1);
   c.fillStyle='#b9d0e4';c.fillText(v.toFixed(0),w-78,y(v)+5);
  }
  if(!sticks){
   for(const [from,to,label,color] of [[5,8,'5-MIN ZONE','#9a41cc25'],[14,15,'SETTLE','#d9ad4025']]){
    c.fillStyle=color;
    c.fillRect(x(start+(end-start)*from/15),12,(to-from)*(w-100)/15,h-36);
    c.fillStyle='#c895eb';
    c.fillText(label,x(start+(end-start)*from/15)+2,25);
   }
  }
  if(Number.isFinite(target)){
   c.strokeStyle='#ffc776';c.setLineDash([6,5]);c.beginPath();c.moveTo(16,y(target));c.lineTo(w-84,y(target));c.stroke();c.setLineDash([]);
  }
  if(sticks){
   c.font='bold 43px monospace';
   c.fillStyle='#b8a9dd12';
   c.fillText('BTCUSD | 5s',w*.23,h*.49);
   const peakVolume=Math.max(0,...points.map(p=>p.volume));
   for(const p of points){
    c.fillStyle=p.close>=p.open?'#58e7ae':'#ff789c';
    if(peakVolume>0&&p.volume>0){
     const height=36*p.volume/peakVolume;
     c.globalAlpha=.48;
     c.fillRect(x(p.t)-3,h-18-height,8,height);
     c.globalAlpha=1;
    }
    c.fillRect(x(p.t),y(p.high),2,Math.max(1,y(p.low)-y(p.high)));
    c.fillRect(x(p.t)-3,Math.min(y(p.open),y(p.close)),8,Math.max(2,Math.abs(y(p.open)-y(p.close))));
   }
   // Pattern names are intentionally hidden. The chart only displays
   // actionable BUY UP/DOWN, SELL UP/DOWN and FLIP markers below.
   // Keep every action attached to the exact 5-second candle that was live
   // when the engine emitted it. Labels are offset into readable lanes.
   const visibleEvents=signalEvents.filter(e=>{
    const t=Number.isFinite(e.candleAt)?e.candleAt:e.at;
    return t>=points[0].t&&t<=points.at(-1).t;
   });
   const laneRight=[-Infinity,-Infinity,-Infinity,-Infinity];
   const palette={
    'buy-up':{bg:'#0b4a35',edge:'#39e6a1',fg:'#b8ffdf'},
    'buy-down':{bg:'#542032',edge:'#ff6689',fg:'#ffe0e8'},
    sell:{bg:'#623313',edge:'#ffb45e',fg:'#fff0d5'},
    flip:{bg:'#40336f',edge:'#b69aff',fg:'#eee6ff'}
   };
   visibleEvents.forEach(event=>{
    const t=Number.isFinite(event.candleAt)?event.candleAt:event.at;
    const candle=points.find(p=>p.t===t)||points.reduce((best,p)=>Math.abs(p.t-t)<Math.abs(best.t-t)?p:best,points[0]);
    const px=x(candle.t),style=palette[event.kind]||palette.flip;
    const price=Number.isFinite(event.price)?event.price:candle.close;
    const anchorY=y(price);
    const lane=laneRight.findIndex(right=>px-right>=138);
    const chosenLane=lane>=0?lane:laneRight.indexOf(Math.min(...laneRight));
    laneRight[chosenLane]=px;
    const width=Math.min(144,Math.max(82,event.label.length*6.5+16));
    const left=Math.max(8,Math.min(w-width-88,px-width/2));
    const above=event.kind==='buy-down'||event.kind==='sell';
    const py=Math.max(12,Math.min(h-32,anchorY+(above?-35:24)+chosenLane*22));
    c.strokeStyle=style.edge;c.lineWidth=1.6;c.beginPath();
    c.moveTo(px,anchorY);c.lineTo(px,above?py+19:py);c.stroke();
    c.fillStyle=style.bg;c.strokeStyle=style.edge;c.lineWidth=1.5;
    c.beginPath();c.roundRect(left,py,width,19,5);c.fill();c.stroke();
    c.font='bold 10px system-ui';c.fillStyle=style.fg;
    c.fillText(event.label,left+7,py+13);
    c.fillStyle=style.edge;c.beginPath();c.arc(px,anchorY,4,0,Math.PI*2);c.fill();
   });
  }else{
   if(Number.isFinite(width)){
    c.fillStyle='#8c8bff35';c.beginPath();
    c.moveTo(x(latest.t),y(latest.close));
    c.lineTo(x(end),y(latest.close+width));
    c.lineTo(x(end),y(latest.close-width));
    c.closePath();c.fill();
    statusText+=' · Shading: recent volatility estimate';
   }
   c.beginPath();
   points.forEach((p,i)=>i?c.lineTo(x(p.t),y(p.close)):c.moveTo(x(p.t),y(p.close)));
   const baseline=Number.isFinite(target)?y(target):h-18;
   c.lineTo(x(latest.t),baseline);c.lineTo(x(points[0].t),baseline);c.closePath();
   c.fillStyle=latest.close>=target?'#1caa7950':'#f3316550';c.fill();
   c.strokeStyle='#d59aff';c.lineWidth=3;c.beginPath();
   points.forEach((p,i)=>i?c.lineTo(x(p.t),y(p.close)):c.moveTo(x(p.t),y(p.close)));
   c.stroke();
   if(Number.isFinite(target)){
    c.fillStyle='#ffe094';
    c.fillText('TARGET '+target.toFixed(2),w-228,y(target)-6);
   }
  }
  c.fillStyle=Number.isFinite(target)?(latest.close>=target?'#3cf4a0':'#ff4b78'):(latest.close>=latest.open?'#3cf4a0':'#ff4b78');
  c.beginPath();c.arc(x(latest.t),y(latest.close),4,0,2*Math.PI);c.fill();
  const labelY=Math.max(14,Math.min(h-28,y(latest.close)-9));
  c.fillRect(w-82,labelY,80,18);
  c.font='13px monospace';
  c.fillStyle='#100a1a';
  c.fillText(latest.close.toFixed(2),w-78,labelY+13);
  setDeskText(chart.status,statusText);
 }
 function advanceCandleClock(now=Date.now()){
  const current=candles.at(-1);
  if(!current)return;
  const bucket=Math.floor(now/5000)*5000;
  if(bucket<=current.t)return;
  // Close/evaluate the last traded candle exactly once. Flat clock-fill bars
  // keep the chart timeline continuous but never generate pattern entries.
  if(!current.synthetic)evaluateClosedBtcCandle(candles.length-1);
  let close=current.close;
  for(let gap=current.t+5000;gap<=bucket;gap+=5000){
   candles.push({t:gap,open:close,high:close,low:close,close,volume:0,synthetic:true});
   if(candles.length>180)candles.shift();
  }
  persistCandles();
 }
 function paint(){
  if(document.hidden)return;
  advanceCandleClock();

  const market=latestPositionQuotes.find(row=>row.asset==='BTC')?.market;
  const start=Date.parse(market?.open_time||''),end=Date.parse(market?.close_time||'');
  const now=Date.now(),target=Number(market?.floor_strike);
  draw(round,end>now?candles.filter(p=>p.t>=start&&p.t<end):[],start,end,target>0?target:NaN,false);
  draw(fast,candles.filter(p=>p.t>=now-180000),now-180000,now,NaN,true);
 }
 paint();
 setInterval(paint,1000);
}
function mountBtcRoundCard(){
 const desk=$('btcMarketDesk');
 if(!desk)return;
 desk.innerHTML=`
 <div class="market-desk-top">
  <section class="btc-round-card"><span class="market-desk-icon" aria-hidden="true">₿</span><h3>Bitcoin · KXBTC15M</h3><span class="market-desk-badge" data-btc="tileDirection">WAIT</span><strong class="market-desk-price" data-btc="spot">—</strong><small data-btc="summary">Waiting for live prices</small></section>
  <section class="btc-round-card"><span class="market-desk-icon" aria-hidden="true">Au</span><h3>Gold · KXGOLD15M</h3><strong class="market-desk-price" data-gold-target>—</strong><small data-gold-status>Loading Kalshi Gold</small></section>
  <section class="btc-round-card"><h3>Market clock · PT</h3><strong class="market-desk-price" data-btc="marketClock">—</strong><small>Round closes <span data-btc="clock">—</span></small></section>
 </div>
 <div class="market-desk-middle">
  <section class="btc-round-card">
   <h3>Signal</h3><span class="market-desk-badge" data-side="confidenceBadge">—</span><div class="btc-call"><small>Market direction · TradingView 1s</small><strong data-side="call">WAIT</strong><small data-btc="roundTime"></small></div>
   <div class="btc-action"><small>Action Oracle · Live Market Signals</small><strong data-side="action">WAIT</strong></div>
  </section>
  <section class="btc-round-card">
   <h3>Confidence</h3>
   <div class="btc-gauge"><div class="btc-arc" data-side="meter"><strong data-side="confidence">—</strong><i aria-hidden="true"></i></div><small>Round call confidence</small></div>
   <div class="market-desk-risk"><small>Flip risk index · direction check</small><strong data-side="flip">—</strong><span class="market-desk-risk-bar" data-side="flipBar" aria-hidden="true"></span></div>
  </section>
  <section class="btc-round-card">
   <header><h3>Kalshi live telemetry</h3><small data-btc="age">Waiting for quotes</small></header>
   <small data-btc="ticker">—</small><small>BTC price up in next 15 mins?</small>
   <div class="market-desk-target"><div><small>Current live target price</small><strong data-btc="target">—</strong></div><div><small>Spot now</small><strong data-btc="spotNow">—</strong></div></div>
   <div class="market-desk-gap"><small>Spot vs target</small><strong data-btc="gap">—</strong></div>
   <div class="market-desk-quotes">
    <div><small>Yes bid</small><strong data-btc="yesBid">—</strong></div>
    <div><small>Yes ask</small><strong data-btc="yesAsk">—</strong></div>
    <div><small>No bid</small><strong data-btc="noBid">—</strong></div>
    <div><small>No ask</small><strong data-btc="noAsk">—</strong></div>
   </div>
  </section>
 </div><div class="market-desk-charts"></div>`;
 const gold=desk.querySelector('[data-gold-target]');
 const goldStatus=desk.querySelector('[data-gold-status]');
 let spotTick;
 window.addEventListener('banktrades:btc-spot-tick',({detail})=>{
  if(Number.isFinite(detail?.t)&&Number.isFinite(detail?.price)&&detail.price>0&&(!spotTick||detail.t>=spotTick.t))spotTick=detail;
 });
 let goldBusy=false;
 async function refreshGold(){
  if(goldBusy||document.hidden)return;
  goldBusy=true;
  const target=gold,status=goldStatus;
  try{
   const result=await fetch('/api/data?mode=gold-round',{cache:'no-store',signal:AbortSignal.timeout(8000)});
   if(!result.ok)throw Error('Gold request failed');
   const {market}=await result.json(),strike=Number(market?.floor_strike);
   target.textContent=strike>0&&Number.isFinite(strike)?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(strike):'—';
   status.textContent=market?'Kalshi target · '+market.ticker+' · UP '+goldAsk(price(market,'yes_ask'))+' / DOWN '+goldAsk(price(market,'no_ask')):'No active Gold round';
  }catch{
   target.textContent='—';status.textContent='Gold feed unavailable';
  }finally{goldBusy=false}
 }
 const goldAsk=value=>Number.isFinite(value)&&value>=0&&value<=100?value.toFixed(1)+'%':'—';
 refreshGold();
 setInterval(refreshGold,15000);
 mountBtcLiveCharts(desk.querySelector('.market-desk-charts'));
 const sideFields=Object.fromEntries([...desk.querySelectorAll('[data-side]')].map(el=>[el.dataset.side,el]));
 const fields=Object.fromEntries([...desk.querySelectorAll('[data-btc]')].map(el=>[el.dataset.btc,el]));
 const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
 const pacific=new Intl.DateTimeFormat('en-US',{timeZone:'America/Los_Angeles',hour:'numeric',minute:'2-digit'});
 const marketClock=new Intl.DateTimeFormat('en-US',{timeZone:'America/Los_Angeles',hour:'numeric',minute:'2-digit',second:'2-digit'});
 const percent=value=>Number.isFinite(value)&&value>=0&&value<=100?value.toFixed(1)+'%':'—';
 function paint(){
  const now=Date.now();
  const market=latestPositionQuotes.find(row=>row.asset==='BTC')?.market;
  const close=Date.parse(market?.close_time||'');
  const active=Boolean(market?.ticker&&close>now&&Date.parse(market.open_time)<=now);
  const age=now-latestPositionQuoteAt;
  const quotesFresh=active&&age>=0&&age<15000;
  const signal=engineSignals.find(row=>row.asset==='BTC');
  const feed=signal?.tradingView;
  const direction=active?btcRoundDirection(market,feed,now):'WAIT';
  setDeskText(sideFields.call,direction);
  sideFields.call.dataset.direction=direction;
  setDeskText(fields.tileDirection,direction);
  fields.tileDirection.dataset.direction=direction;
  sideFields.meter.dataset.direction=direction;
  setDeskText(sideFields.action,quotesFresh&&signal?.ticker===market.ticker&&!signal.displayEntryBlock?(signal.action||'WAIT').replace('BUY YES','BUY UP').replace('BUY NO','BUY DOWN'):'WAIT');
  sideFields.action.dataset.direction=sideFields.action.textContent.includes('UP')?'UP':sideFields.action.textContent.includes('DOWN')||/SELL|EXIT/.test(sideFields.action.textContent)?'DOWN':'';
  const round=signal?.roundCall;
  const score=round?.confidencePercent;
  const scoreFresh=active&&round?.ticker===market.ticker&&now-round.asOf>=0&&now-round.asOf<90000&&Number.isFinite(score)&&score>=0&&score<=100;
  const confidence=scoreFresh?Math.round(score)+'%':'—';
  setDeskText(sideFields.confidence,confidence);
  setDeskText(sideFields.confidenceBadge,confidence);
  sideFields.confidenceBadge.dataset.direction=direction;
  sideFields.meter.style.setProperty('--btc-sweep',(scoreFresh?score*1.8:0)+'deg');
  sideFields.meter.classList.toggle('has-score',scoreFresh);
  const liveAge=now-feed?.candleCloseAt;
  const opposite=active&&feed?.ticker===market.ticker&&feed.status==='FRESH'&&liveAge>=0&&liveAge<=20000&&
    ((direction==='UP'&&feed.direction==='DOWN')||(direction==='DOWN'&&feed.direction==='UP'));
  sideFields.flipBar.dataset.state=opposite?'opposing':direction==='WAIT'?'pending':'aligned';
  setDeskText(sideFields.flip,opposite?'TradingView flipped '+feed.direction:direction==='WAIT'?'Awaiting direction':'No opposite TradingView tick');
  const seconds=Math.max(0,Math.ceil((close-now)/1000));
  setDeskText(fields.age,quotesFresh?'Quotes '+Math.floor(age/1000)+'s ago':active?'Quotes stale':'Waiting for active round');
  const timer=active?Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'):'—';
  setDeskText(fields.roundTime,active?timer+' left · '+market.ticker:'Waiting for active round');
  setDeskText(fields.ticker,active?market.ticker:'—');
  setDeskText(fields.clock,active?pacific.format(close):'—');
  const target=Number(market?.floor_strike);
  setDeskText(fields.target,active&&target>0&&Number.isFinite(target)?dollars.format(target):'—');
  setDeskText(fields.marketClock,marketClock.format(now));
  const spotAge=now-spotTick?.t;
  const spotFresh=spotAge>=0&&spotAge<15000;
  const spot=spotFresh?dollars.format(spotTick.price):'—';
  setDeskText(fields.spot,spot);
  setDeskText(fields.spotNow,spot);
  const gap=active&&spotFresh&&target>0&&Number.isFinite(target)?spotTick.price-target:NaN;
  setDeskText(fields.gap,Number.isFinite(gap)?(gap>0?'+':'')+dollars.format(gap)+' · '+(gap/target*100).toFixed(3)+'%':'—');
  fields.gap.dataset.direction=gap>0?'UP':gap<0?'DOWN':'';
  setDeskText(fields.summary,Number.isFinite(gap)?'vs target '+fields.gap.textContent+' · '+timer+' left':spotFresh?'Coinbase BTC-USD':'Waiting for fresh Coinbase ticks');
  for(const [field,key] of [['yesBid','yes_bid'],['yesAsk','yes_ask'],['noBid','no_bid'],['noAsk','no_ask']]){
   setDeskText(fields[field],quotesFresh?percent(price(market,key)):'—');
  }
 }
 paint();
 setInterval(()=>{if(!document.hidden)paint()},1000);
 window.addEventListener('banktrades:shared-signals',paint);
}
mountBtcRoundCard();
update();refreshSharedSignalTable();refreshPaperPositions();
// Recheck immediately on return from background or after connectivity is restored.
function resumeLiveMonitoring(){if(document.hidden)return;lastFetch=0;signalLastFetch=0;update();refreshSharedSignalTable();refreshPaperPositions();reconcileHealth()}
document.addEventListener('visibilitychange',resumeLiveMonitoring);
window.addEventListener('online',resumeLiveMonitoring);
window.addEventListener('paper-bot-state-changed',refreshPaperPositions);
setInterval(refreshPaperPositions,12000);setInterval(()=>{update();refreshSharedSignalTable();reconcileHealth()},1000);

/* Isolated manual-position dashboard monitor.
   Read-only quotes and exit guidance only; this UI never submits exchange orders. */
const manualExitHistoryKey='banktrades:manual-position-exits:v1';
let manualPositionPanel=null,liveTraderEnabled=false;
let netlifyBotTradeView=null,repaintNetlifyBotTradeView=()=>{};
function readManualPositionsForPanel(){
 try{const value=JSON.parse(localStorage.getItem('banktrades:manual-positions:v1')||'{}');return value&&typeof value==='object'&&!Array.isArray(value)?value:{};}catch{return {};}
}
function readManualExitHistory(){
 try{const value=JSON.parse(localStorage.getItem(manualExitHistoryKey)||'[]');return Array.isArray(value)?value.slice(-20):[];}catch{return [];}
}
function mountManualPositionPanel(){
  const preferredHost=document.querySelector('.bt-command-grid.bt-command-stacked .bt-command-middle');
  if(manualPositionPanel?.isConnected){
    if(preferredHost&&manualPositionPanel.parentElement!==preferredHost)preferredHost.prepend(manualPositionPanel);
    return manualPositionPanel;
  }
  const host=preferredHost||$('liveTerminal')||$('premiumAI')?.parentElement||$('premiumRows')?.closest('section');
  if(!host)return null;
  const panel=document.createElement('section');panel.id='btManualPositionManager';panel.className='card';
  const pulse=document.createElement('style');
  pulse.textContent='@keyframes bt-live-pulse{0%,100%{box-shadow:0 0 5px #22c55e,0 0 12px #22c55e55;filter:brightness(1)}50%{box-shadow:0 0 14px #4ade80,0 0 28px #22c55e99;filter:brightness(1.35)}}#btLiveAutoMoneyStart[data-live=true]{border-color:#4ade80!important;background:#166534!important;color:#dcfce7!important}';
  panel.append(pulse);
  panel.style.cssText='margin:0 0 8px;padding:12px;border:2px solid #22c55e;border-radius:14px;background:linear-gradient(145deg,#0b241e,#091522);color:#f8fafc';
  const heading=document.createElement('h3');heading.textContent='LIVE POSITION PROTECTOR';heading.style.cssText='margin:0 0 5px;font-weight:1000;letter-spacing:.04em;font-size:18px;color:#86efac';
  const subtitle=document.createElement('p');subtitle.textContent='Kalshi account positions · live sell bid · automatic take-profit / stop-loss';subtitle.style.cssText='margin:0 0 10px;font-size:12px;opacity:.85';
  const status=document.createElement('div');status.id='btManualPositionStatus';status.style.cssText='font-size:12px;margin-bottom:8px';
  const liveState=document.createElement('div');liveState.id='btAutoTradeState';liveState.style.cssText='margin:8px 0;padding:9px 10px;border:2px solid #22c55e;border-radius:12px;background:#14532d;color:#dcfce7;text-align:center;font-weight:1000;font-size:13px';
  const controls=document.createElement('div');controls.id='btPositionProtectionControls';controls.style.cssText='display:flex;gap:8px;flex-wrap:nowrap;margin:10px 0';
  const forceStart=document.createElement('button');forceStart.type='button';forceStart.id='btForceStartAutoTrading';forceStart.textContent='⚡ FORCE START AUTO TRADING';forceStart.style.cssText='flex:1.2;min-width:0;padding:10px 6px;border:2px solid #facc15;border-radius:12px;background:#854d0e;color:#fef3c7;font-weight:1000;font-size:13px';
  const authenticate=document.createElement('button');authenticate.type='button';authenticate.id='btAuthenticateKalshi';authenticate.textContent='🔐 AUTHENTICATE KALSHI';authenticate.style.cssText='flex:1;min-width:0;padding:10px 6px;border:2px solid #60a5fa;border-radius:12px;background:#1e3a8a;color:#dbeafe;font-weight:1000;font-size:13px';
  const start=document.createElement('button');start.type='button';start.id='btPositionProtectionStart';start.textContent='▶ START PROTECTION';start.style.cssText='flex:1;min-width:0;padding:10px 6px;border:2px solid #4ade80;border-radius:12px;background:#14532d;color:#dcfce7;font-weight:1000;font-size:13px';
  const stop=document.createElement('button');stop.type='button';stop.id='btPositionProtectionStop';stop.textContent='■ STOP PROTECTION';stop.style.cssText='flex:1;min-width:0;padding:10px 6px;border:2px solid #fb7185;border-radius:12px;background:#4c0519;color:#ffe4e6;font-weight:1000;font-size:13px';
  controls.style.flexWrap='wrap';
  controls.append(authenticate,forceStart,start,stop);
  const amountRow=document.createElement('div');amountRow.id='btLiveEntryAmountRow';amountRow.style.cssText='display:flex;align-items:end;gap:8px;flex-wrap:wrap;margin:8px 0 10px;padding:10px;border:1px solid #22d3ee;border-radius:10px;background:#082f49';
  const amountLabel=document.createElement('label');amountLabel.textContent='ENTRY AMOUNT PER TRADE ($)';amountLabel.style.cssText='display:flex;flex-direction:column;gap:5px;flex:1;min-width:140px;color:#bae6fd;font-size:12px;font-weight:1000';
  const amountInput=document.createElement('input');amountInput.id='btLiveEntryAmount';amountInput.type='number';amountInput.inputMode='decimal';amountInput.min='0.01';amountInput.max='100';amountInput.step='0.01';amountInput.value='20.00';amountInput.style.cssText='width:100%;box-sizing:border-box;padding:10px;border:2px solid #22d3ee;border-radius:8px;background:#0c1b2e;color:#fff;font-size:20px;font-weight:1000';
  amountLabel.append(amountInput);
  const saveAmount=document.createElement('button');saveAmount.type='button';saveAmount.id='btSaveLiveEntryAmount';saveAmount.textContent='SAVE AMOUNT';saveAmount.style.cssText='padding:11px 14px;border:2px solid #38bdf8;border-radius:9px;background:#075985;color:#fff;font-weight:1000';
  const amountStatus=document.createElement('small');amountStatus.id='btLiveEntryAmountStatus';amountStatus.style.cssText='display:block;flex-basis:100%;color:#cbd5e1;font-size:11px';amountStatus.textContent='Amount per Pro Scalper trade · daily spend, loss and exposure limits still apply.';
  amountRow.append(amountLabel,saveAmount,amountStatus);
  const actionStatus=document.createElement('small');actionStatus.id='btPositionProtectionActionStatus';actionStatus.style.cssText='display:block;margin:5px 0 10px;font-size:11px;color:#cbd5e1';
  const accountHeading=document.createElement('strong');accountHeading.textContent='KALSHI ACCOUNT POSITIONS';accountHeading.style.cssText='display:block;margin:12px 0 6px;font-size:12px;color:#a7f3d0';
  const botPositions=document.createElement('div');botPositions.id='btNetlifyTradePositions';
  const accountList=document.createElement('div');accountList.id='btKalshiAccountPositions';
  const list=document.createElement('div');list.id='btManualPositionRows';
  panel.append(heading,subtitle,status,liveState,controls,amountRow,actionStatus,accountHeading,botPositions,accountList,list);
  host.prepend(panel);manualPositionPanel=panel;

  repaintNetlifyBotTradeView=()=>{
    if(!botPositions.isConnected)return;
    botPositions.replaceChildren();
    const view=netlifyBotTradeView;
    const title=document.createElement('strong');title.textContent='PRO SCALPER · VERIFIED KALSHI FILLS';title.style.cssText='display:block;margin:8px 0 5px;color:#93c5fd;font-size:12px';
    botPositions.append(title);
    const signal=document.createElement('small');signal.textContent='PRO SCALPER: '+(view?.proScalperAction||'WAITING FOR SIGNAL')+(view?.proScalperTicker?' · '+view.proScalperTicker:'');signal.style.cssText='display:block;margin:3px 0 8px;color:#bfdbfe';botPositions.append(signal);
    if(!view||view.status!=='VERIFIED'){
      const note=document.createElement('small');note.textContent='No verified bot fill yet'+(view?.reason?' · '+String(view.reason).replaceAll('_',' '):'')+' · Pro Scalper is waiting for signal.';note.style.cssText='display:block;padding:8px;border:1px solid #475569;border-radius:8px;color:#cbd5e1';botPositions.append(note);return;
    }
    const positions=Array.isArray(view.positions)?view.positions:[];
    if(!positions.length){const note=document.createElement('small');note.textContent='No open bot-filled position. Confirmed Kalshi fills appear here.';note.style.cssText='display:block;padding:8px;border:1px solid #475569;border-radius:8px;color:#cbd5e1';botPositions.append(note);}
    for(const p of positions){
      const side=String(p.side||'').toLowerCase();
      const market=latestPositionQuotes.find(x=>x.market?.ticker===p.ticker)?.market;
      const bid=market?price(market,side==='up'?'yes_bid':'no_bid'):Number(p.bidCents);
      const quoteAt=market?latestPositionQuoteAt:Number(p.quoteAt);
      const fresh=Number.isFinite(bid)&&bid>0&&Number.isFinite(quoteAt)&&Date.now()-quoteAt>=0&&Date.now()-quoteAt<=15000;
      const qty=Number(p.qty)||0,entry=Number(p.entryCents??p.entryPriceCents);
      const pnl=fresh&&Number.isFinite(entry)?(qty*bid-entry*qty)/100:null;
      const card=document.createElement('div');card.style.cssText='margin:7px 0;padding:10px;border:2px solid '+(pnl===null?'#64748b':pnl>=0?'#22c55e':'#fb7185')+';border-radius:10px;background:#111827';
      const name=document.createElement('strong');name.textContent='BOUGHT '+side.toUpperCase()+' · '+p.ticker;name.style.cssText='display:block;font-size:14px;color:'+(side==='up'?'#4ade80':'#fda4af');
      const entryLine=document.createElement('div');entryLine.textContent='ENTRY '+(Number.isFinite(entry)?entry.toFixed(1)+'¢':'—')+' · '+qty+' CONTRACTS';
      const exitLine=document.createElement('div');exitLine.textContent='LIVE EXIT BID '+(fresh?bid.toFixed(1)+'¢ ('+bid.toFixed(1)+'%)':'WAITING FOR FRESH BID');
      const profit=document.createElement('strong');profit.textContent=pnl===null?'LIVE P/L —':(pnl>=0?'+':'−')+'$'+Math.abs(pnl).toFixed(2);profit.style.cssText='display:block;margin-top:5px;font-size:20px;color:'+(pnl===null?'#cbd5e1':pnl>=0?'#4ade80':'#fda4af');
      const action=document.createElement('small');action.textContent='PRO SCALPER EXIT: '+(view.proScalperTicker===p.ticker?view.proScalperAction||'MONITORING':'MONITORING · TAKE PROFIT / STOP LOSS');action.style.cssText='display:block;margin-top:5px;color:#bfdbfe';
      card.append(name,entryLine,exitLine,profit,action);botPositions.append(card);
    }
    for(const t of (view.history||[]).slice(0,3)){
      if(t.result==='OPEN')continue;
      const row=document.createElement('small');row.style.cssText='display:block;margin:4px 0;color:#cbd5e1';
      row.textContent=t.ticker+' · EXIT '+(Number.isFinite(t.exitPriceCents)?t.exitPriceCents.toFixed(1)+'¢':'verified fill')+' · REALIZED '+(Number(t.netCents)>=0?'+':'−')+'$'+(Math.abs(Number(t.netCents))/100).toFixed(2);
      botPositions.append(row);
    }
  };

  async function refreshProtectionButtons(){
    try{
      const liveResponse=await fetch('/.netlify/functions/netlify-auto-trader-control',{credentials:'same-origin',cache:'no-store'});
      const live=await liveResponse.json();
      if(!liveResponse.ok)throw Error(live.error||'Netlify live-trader status unavailable');
      let d={manualPositionsError:'Position-only protection status unavailable'};
      try{
        const response=await fetch('/.netlify/functions/kalshi-live-control?includePositions=1',{credentials:'same-origin',cache:'no-store'});
        const data=await response.json();
        if(response.ok)d=data;else d.manualPositionsError=data.error||'Position-only protection status unavailable';
      }catch(error){d.manualPositionsError=error.message||'Position-only protection status unavailable';}
      netlifyBotTradeView=live.tradeView||null;repaintNetlifyBotTradeView();
      const savedCents=Number(live.limits?.entryAmountCents);
      const amountInput=$('btLiveEntryAmount'),amountStatus=$('btLiveEntryAmountStatus');
      if(amountInput&&Number.isFinite(savedCents)&&savedCents>0&&!amountInput.matches(':focus'))amountInput.value=(savedCents/100).toFixed(2);
      if(amountStatus&&Number.isFinite(savedCents)&&savedCents>0)amountStatus.textContent='Saved per-trade amount: $'+(savedCents/100).toFixed(2)+' · daily spend, loss and exposure limits still apply.';
      const fullLive=live.enabled===true,protectionOnly=d.enabled===true&&d.protectionOnly===true;
      liveTraderEnabled=fullLive;
      forceStart.disabled=false;start.disabled=false;stop.disabled=!fullLive&&!protectionOnly&&!d.busy;
      liveState.textContent=fullLive?'● LIVE · AUTO TRADING ARMED':protectionOnly?'● EXIT-ONLY PROTECTION ARMED':'● AUTO TRADING NOT ARMED';
      liveState.style.borderColor=fullLive||protectionOnly?'#22c55e':'#f59e0b';liveState.style.background=fullLive||protectionOnly?'#14532d':'#78350f';liveState.style.animation=fullLive?'bt-live-pulse 1.1s ease-in-out infinite':'none';
      forceStart.textContent=fullLive?'⚡ AUTO TRADING ARMED':'⚡ FORCE START AUTO TRADING';
      forceStart.style.opacity=fullLive?'.85':'1';
      actionStatus.textContent=fullLive
        ?'🟢 LIVE · NETLIFY AUTO TRADER ARMED · '+(live.heartbeat?.status||'WAITING FOR SIGNAL').replaceAll('_',' ')
        :live.schedulerHeartbeat?.status==='FAILED'?'NETLIFY SCHEDULER ERROR · '+String(live.schedulerHeartbeat.reason||'UNKNOWN').replaceAll('_',' ')
        :protectionOnly?'EXIT-ONLY PROTECTION IS ARMED · use yellow FORCE START AUTO TRADING to enable Pro Scalper entries.':'Yellow FORCE START AUTO TRADING arms Pro Scalper. Green START PROTECTION only protects existing positions.';
      actionStatus.style.color=fullLive||protectionOnly?'#4ade80':'#cbd5e1';
      accountList.replaceChildren();
      if(d.manualPositionsError){
        const err=document.createElement('small');err.textContent='Kalshi position read unavailable: '+d.manualPositionsError;err.style.color='#fbbf24';accountList.append(err);
      }else if(!Array.isArray(d.manualPositions)||!d.manualPositions.length){
        const empty=document.createElement('small');empty.textContent='No open Kalshi positions detected. Live auto trading can still be armed; the account will be checked again automatically.';empty.style.cssText='display:block;padding:9px;border:1px solid #334155;border-radius:9px;color:#cbd5e1';accountList.append(empty);
      }else{
        let totalCents=0,valued=0,totalQty=0;
        for(const p of d.manualPositions){
          const side=String(p.side||'').toLowerCase(),bid=Number(p.bidCents),qty=Number(p.qty)||0,pnl=Number(p.estimatedPnlCents);
          const fresh=Number.isFinite(p.quoteAt)&&Date.now()-p.quoteAt>=0&&Date.now()-p.quoteAt<=15000&&Number.isFinite(bid)&&bid>0;
          const card=document.createElement('div');card.style.cssText='margin:8px 0;padding:10px;border:1px solid #475569;border-radius:10px;background:#0b1220';
          const name=document.createElement('strong');name.textContent=p.ticker+' · '+side.toUpperCase();
          const value=document.createElement('strong');value.textContent=fresh&&Number.isFinite(pnl)?(pnl>=0?'+':'−')+'$'+(Math.abs(pnl)/100).toFixed(2):'WAITING FOR FRESH BID';value.style.cssText='display:block;font-size:22px;color:'+(pnl>=0?'#4ade80':'#fda4af');
          const detail=document.createElement('small');detail.textContent='ENTRY '+(Number.isFinite(Number(p.entryCents))?Number(p.entryCents).toFixed(1)+'¢':'—')+' · LIVE BID '+(fresh?bid.toFixed(1)+'¢':'—')+' · '+qty+' contracts';
          card.append(name,value,detail);accountList.append(card);
          if(fresh&&Number.isFinite(pnl)){totalCents+=pnl;valued++;}totalQty+=qty;
        }
        const total=document.createElement('p');total.textContent='TOTAL OPEN P&L '+(valued?(totalCents>=0?'+':'−')+'$'+(Math.abs(totalCents)/100).toFixed(2):'WAITING FOR LIVE BIDS')+' · '+totalQty+' contracts';accountList.append(total);
      }
    }catch(error){
      // A failed status read must not permanently disable START. The POST
      // endpoint performs its own owner, snapshot, risk and lock validation.
      forceStart.disabled=false;start.disabled=false;stop.disabled=true;liveState.textContent='● AUTO TRADING STATUS UNAVAILABLE';liveState.style.borderColor='#f59e0b';liveState.style.background='#78350f';
      actionStatus.textContent='STATUS UNAVAILABLE · '+error.message+' · Yellow FORCE START remains available; Netlify will validate the account before arming.';
      actionStatus.style.color='#fbbf24';
    }
  }
  async function protectionAction(action){
    const isStart=action==='protect-start',stopLive=action==='protect-stop'&&liveTraderEnabled;
    if((stop.disabled&&action==='protect-stop'&&!stopLive))return;
    if(isStart&&!window.confirm('START EXIT-ONLY PROTECTION? This manages verified existing positions; it does not open new trades.'))return;
    if(stopLive&&!window.confirm('STOP LIVE AUTO TRADING? New entries stop. Existing Kalshi positions are not automatically liquidated.'))return;
    if(!isStart&&!stopLive&&!window.confirm('STOP EXIT PROTECTION? Existing positions are not automatically liquidated.'))return;
    start.disabled=true;stop.disabled=true;
    actionStatus.textContent=isStart?'Starting exit-only position protection…':'Stopping live execution…';
    try{
      const endpoint=stopLive?'/.netlify/functions/netlify-auto-trader-control':'/.netlify/functions/kalshi-live-control';
      const serverAction=stopLive?'stop':action;
      const confirmation=isStart?'START_POSITION_PROTECTION':undefined;
      const response=await fetch(endpoint,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:serverAction,confirmation})});
      const data=await response.json();
      if(!response.ok)throw Error((data.error||'HTTP '+response.status)+(data.reason?' · '+data.reason:''));
      actionStatus.textContent=isStart?'🟢 EXIT-ONLY PROTECTION STARTED. Auto entries remain off.':'Live execution stopped. Existing positions were not liquidated.';
      actionStatus.style.color=isStart||stopLive?'#4ade80':'#fbbf24';
      await refreshProtectionButtons();
    }catch(error){actionStatus.textContent='ACTION FAILED: '+error.message;actionStatus.style.color='#fda4af';await refreshProtectionButtons();}
  }
  async function authenticateKalshi(){
    authenticate.disabled=true;
    actionStatus.textContent='CHECKING SAVED KALSHI CREDENTIALS · read-only authentication…';
    actionStatus.style.color='#bfdbfe';
    try{
      const statusResponse=await fetch('/.netlify/functions/kalshi-credentials',{credentials:'same-origin',cache:'no-store'});
      const status=await statusResponse.json();
      if(!statusResponse.ok)throw Error(status.error||'CREDENTIAL_STATUS_HTTP_'+statusResponse.status);
      if(!status.credentialsStored){
        throw Error(status.reason||'NO_ENCRYPTED_KALSHI_CREDENTIALS_SAVED · connect a newly generated Kalshi API key first.');
      }
      if(status.connected===true){
        actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
        actionStatus.style.color='#4ade80';
        return;
      }
      const response=await fetch('/.netlify/functions/kalshi-credentials',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'authenticate'})});
      const data=await response.json();
      if(!response.ok)throw Error(data.error||'KALSHI_AUTHENTICATION_FAILED');
      actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
      actionStatus.style.color='#4ade80';
    }catch(error){
      actionStatus.textContent='KALSHI AUTHENTICATION FAILED · '+error.message;
      actionStatus.style.color='#fda4af';
    }finally{authenticate.disabled=false;}
  }
  async function saveLiveEntryAmount(){
    const input=$('btLiveEntryAmount'),note=$('btLiveEntryAmountStatus'),button=$('btSaveLiveEntryAmount');
    const amount=Number(input?.value);
    if(!Number.isFinite(amount)||amount<0.01||amount>100){if(note)note.textContent='Enter an amount between $0.01 and $100.00.';return;}
    const cents=Math.round(amount*100);
    if(Math.abs(amount*100-cents)>1e-7){if(note)note.textContent='Use an amount with no more than two decimal places.';return;}
    button.disabled=true;if(note)note.textContent='Saving 
    forceStart.disabled=true;start.disabled=true;stop.disabled=true;
    actionStatus.textContent='VERIFYING KALSHI ACCOUNT · checking positions, risk limits and execution lock…';
    const postControl=async(action,extra={})=>{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
      const data=await response.json();
      if(!response.ok){const error=new Error(data.error||'HTTP '+response.status);error.code=data.error||'HTTP_'+response.status;error.detail=data.reason||null;throw error;}
      return data;
    };
    try{
      let data;
      try{
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }catch(firstError){
        const recoverable=['STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED','SETTLEMENT_MISMATCH','SETTLEMENT_REVENUE_MISMATCH'].includes(firstError.code);
        if(!recoverable)throw firstError;
        actionStatus.textContent='SAFE RECOVERY · checking Kalshi positions and resting orders before clearing stale bot history…';
        const flat=await postControl('force-flat-check');
        if(flat.verifiedFlat!==true)throw firstError;
        actionStatus.textContent='ACCOUNT VERIFIED FLAT · retrying FORCE START…';
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }
      actionStatus.textContent='🟢 LIVE AUTO TRADING ARMED · '+(data.status||'ARMED_WAITING')+' · stays on until STOP PROTECTION.';
      actionStatus.style.color='#4ade80';
    }catch(error){actionStatus.textContent='FORCE START FAILED · '+error.code+(error.detail?' · '+error.detail:'')+(error.message!==error.code?' · '+error.message:'');actionStatus.style.color='#fda4af';}
    await refreshProtectionButtons();
  }
  authenticate.addEventListener('click',authenticateKalshi);
  saveAmount.addEventListener('click',saveLiveEntryAmount);
  forceStart.addEventListener('click',forceStartAutoTrading);
  start.addEventListener('click',()=>protectionAction('protect-start'));
  stop.addEventListener('click',()=>protectionAction('protect-stop'));
  refreshProtectionButtons();setInterval(refreshProtectionButtons,60000);
  return panel;
}
function renderManualPositionPanel(){
 const panel=mountManualPositionPanel();if(!panel)return;
 repaintNetlifyBotTradeView();
 const status=$('btManualPositionStatus'),list=$('btManualPositionRows');
 const positions=readManualPositionsForPanel(),entries=Object.entries(positions).filter(([,p])=>p&&typeof p==='object');
 list.replaceChildren();
 const fresh=Number.isFinite(latestPositionQuoteAt)&&Date.now()-latestPositionQuoteAt>=0&&Date.now()-latestPositionQuoteAt<=15000;
 status.textContent=fresh?'● Kalshi quote feed updating · last batch '+Math.max(0,Math.floor((Date.now()-latestPositionQuoteAt)/1000))+'s ago':'⚠ Kalshi quote feed stale or unavailable · no current exit valuation';
 status.style.color=fresh?'#4ade80':'#fbbf24';
 let aggregatePnl=0,valuedPositions=0;
 if(!entries.length){const empty=document.createElement('p');empty.textContent='No local browser entries. Your actual Kalshi account positions are displayed above.';empty.style.fontSize='13px';list.append(empty);}
 for(const [asset,p] of entries){
  const card=document.createElement('article');card.style.cssText='padding:11px;margin:8px 0;border:1px solid #475569;border-radius:10px;background:#0b1220';
  const side=String(p.side||'').toLowerCase(),market=latestPositionQuotes.find(row=>row.asset===asset)?.market;
  const advice=positionAdvice(p,market,latestPositionQuoteAt,engineSignals.find(sig=>sig.asset===asset));
  const bid=market&&market.ticker===p.ticker?price(market,side==='up'?'yes_bid':'no_bid'):NaN;
  const bidFresh=fresh&&market?.ticker===p.ticker&&Number.isFinite(bid)&&bid>0;
  const entry=Number(p.entry),qty=Number(p.qty)||1,fees=Number(p.fees)||0;
  const estimated=bidFresh&&Number.isFinite(entry)?(bid-entry)*qty/100-fees:NaN;
  if(Number.isFinite(estimated)){aggregatePnl+=estimated;valuedPositions++;}
  const title=document.createElement('strong');title.textContent=asset+' · '+String(p.side||'').toUpperCase()+' · '+(p.ticker||'Contract not matched');title.style.cssText='display:block;font-size:14px';
  const pnl=document.createElement('div');pnl.style.cssText='margin:9px 0;padding:10px 12px;border:2px solid '+(Number.isFinite(estimated)?(estimated>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:12px;background:'+(Number.isFinite(estimated)?(estimated>=0?'#052e16':'#450a0a'):'#172033');
  const pnlLabel=document.createElement('span');pnlLabel.textContent='LIVE P&L';pnlLabel.style.cssText='display:block;font-size:11px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
  const pnlValue=document.createElement('strong');const pnlText=Number.isFinite(estimated)?((estimated>=0?'+':'−')+'$'+Math.abs(estimated).toFixed(2)):'—';pnlValue.textContent=pnlText;pnlValue.style.cssText='display:block;font-size:clamp(28px,5vw,40px);line-height:1.05;font-weight:1000;color:'+(Number.isFinite(estimated)?(estimated>=0?'#4ade80':'#fda4af'):'#cbd5e1');
  const pnlNote=document.createElement('small');pnlNote.textContent=bidFresh?'estimated at executable Kalshi bid · fees included':'waiting for fresh matching Kalshi bid';pnlNote.style.cssText='font-size:10px;color:#cbd5e1';
  pnl.append(pnlLabel,pnlValue,pnlNote);
  const quote=document.createElement('div');quote.style.cssText='margin-top:7px;font-size:13px;line-height:1.55';
  quote.textContent='ENTRY '+(Number.isFinite(entry)?entry.toFixed(1)+'¢':'—')+' · LIVE EXIT BID '+(bidFresh?bid.toFixed(1)+'¢':'STALE / NO MATCH')+' · QTY '+qty+' · quote age '+(bidFresh?Math.floor((Date.now()-latestPositionQuoteAt)/1000)+'s':'unverified');
  const decision=document.createElement('div');decision.style.cssText='margin-top:8px;padding:8px;border-radius:8px;font-weight:900;font-size:14px;background:#1e293b';
  const exitReady=bidFresh&&advice?.exit===true;decision.textContent=!bidFresh?'WAIT · LIVE BID NOT VERIFIED':advice?.action||'HOLD';decision.style.color=exitReady?'#fb7185':!bidFresh?'#fbbf24':'#a7f3d0';
  const explanation=document.createElement('small');explanation.style.cssText='display:block;margin-top:5px;font-size:11px;line-height:1.45;opacity:.9';
  explanation.textContent=exitReady?'EXIT SIGNAL · NOT EXECUTED BY THIS BROWSER TRACKER. '+(advice.reason||''):(advice?.reason||'Waiting for a fresh matching Kalshi bid.');
  card.append(title,pnl,quote,decision,explanation);list.append(card);
 }
 const total=document.createElement('div');total.style.cssText='margin:0 0 12px;padding:13px;border:2px solid '+(valuedPositions?(aggregatePnl>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:14px;background:'+(valuedPositions?(aggregatePnl>=0?'#052e16':'#450a0a'):'#172033');
 const totalLabel=document.createElement('div');totalLabel.textContent='TOTAL OPEN POSITION P&L';totalLabel.style.cssText='font-size:12px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
 const totalValue=document.createElement('strong');totalValue.textContent=valuedPositions?(aggregatePnl>=0?'+':'−')+'$'+Math.abs(aggregatePnl).toFixed(2):'—';totalValue.style.cssText='display:block;margin:3px 0;font-size:clamp(34px,6vw,48px);line-height:1.05;font-weight:1000;color:'+(valuedPositions?(aggregatePnl>=0?'#4ade80':'#fda4af'):'#cbd5e1');
 const totalNote=document.createElement('small');totalNote.textContent=valuedPositions?valuedPositions+' browser-tracked position(s) with fresh matching bids':'No browser-tracked position with a fresh matching bid';totalNote.style.cssText='font-size:10px;color:#cbd5e1';
 total.append(totalLabel,totalValue,totalNote);list.prepend(total);
 const history=readManualExitHistory();
 if(history.length){const heading=document.createElement('strong');heading.textContent='RECENT RECORDED EXITS';heading.style.cssText='display:block;margin:12px 0 5px;font-size:12px';list.append(heading);
  for(const item of history.slice(-5).reverse()){const row=document.createElement('small');row.style.cssText='display:block;padding:5px 0;border-top:1px solid #334155;font-size:11px';
   row.textContent=item.asset+' '+String(item.side).toUpperCase()+' · '+item.ticker+' · exit '+Number(item.exitCents).toFixed(1)+'¢ · '+(Number(item.pnl)>=0?'+':'−')+'$'+Math.abs(Number(item.pnl)).toFixed(2)+' · '+new Date(item.closedAt).toLocaleTimeString()+' · USER-REPORTED, NOT EXCHANGE-VERIFIED';list.append(row);}
 }
}
window.addEventListener('banktrades:premium-contracts',renderManualPositionPanel);
window.addEventListener('storage',event=>{if(event.key==='banktrades:manual-positions:v1'||event.key===manualExitHistoryKey)renderManualPositionPanel();});
document.addEventListener('DOMContentLoaded',renderManualPositionPanel);
setInterval(()=>{if(!document.hidden)renderManualPositionPanel()},1000);
})()
+(savedCents/100).toFixed(2)+' · daily spend, loss and exposure limits still apply.';
      const fullLive=live.enabled===true,protectionOnly=d.enabled===true&&d.protectionOnly===true;
      liveTraderEnabled=fullLive;
      forceStart.disabled=false;start.disabled=false;stop.disabled=!fullLive&&!protectionOnly&&!d.busy;
      liveState.textContent=fullLive?'● LIVE · AUTO TRADING ARMED':protectionOnly?'● EXIT-ONLY PROTECTION ARMED':'● AUTO TRADING NOT ARMED';
      liveState.style.borderColor=fullLive||protectionOnly?'#22c55e':'#f59e0b';liveState.style.background=fullLive||protectionOnly?'#14532d':'#78350f';liveState.style.animation=fullLive?'bt-live-pulse 1.1s ease-in-out infinite':'none';
      forceStart.textContent=fullLive?'⚡ AUTO TRADING ARMED':'⚡ FORCE START AUTO TRADING';
      forceStart.style.opacity=fullLive?'.85':'1';
      actionStatus.textContent=fullLive
        ?'🟢 LIVE · NETLIFY AUTO TRADER ARMED · '+(live.heartbeat?.status||'WAITING FOR SIGNAL').replaceAll('_',' ')
        :live.schedulerHeartbeat?.status==='FAILED'?'NETLIFY SCHEDULER ERROR · '+String(live.schedulerHeartbeat.reason||'UNKNOWN').replaceAll('_',' ')
        :protectionOnly?'EXIT-ONLY PROTECTION IS ARMED · use yellow FORCE START AUTO TRADING to enable Pro Scalper entries.':'Yellow FORCE START AUTO TRADING arms Pro Scalper. Green START PROTECTION only protects existing positions.';
      actionStatus.style.color=fullLive||protectionOnly?'#4ade80':'#cbd5e1';
      accountList.replaceChildren();
      if(d.manualPositionsError){
        const err=document.createElement('small');err.textContent='Kalshi position read unavailable: '+d.manualPositionsError;err.style.color='#fbbf24';accountList.append(err);
      }else if(!Array.isArray(d.manualPositions)||!d.manualPositions.length){
        const empty=document.createElement('small');empty.textContent='No open Kalshi positions detected. Live auto trading can still be armed; the account will be checked again automatically.';empty.style.cssText='display:block;padding:9px;border:1px solid #334155;border-radius:9px;color:#cbd5e1';accountList.append(empty);
      }else{
        let totalCents=0,valued=0,totalQty=0;
        for(const p of d.manualPositions){
          const side=String(p.side||'').toLowerCase(),bid=Number(p.bidCents),qty=Number(p.qty)||0,pnl=Number(p.estimatedPnlCents);
          const fresh=Number.isFinite(p.quoteAt)&&Date.now()-p.quoteAt>=0&&Date.now()-p.quoteAt<=15000&&Number.isFinite(bid)&&bid>0;
          const card=document.createElement('div');card.style.cssText='margin:8px 0;padding:10px;border:1px solid #475569;border-radius:10px;background:#0b1220';
          const name=document.createElement('strong');name.textContent=p.ticker+' · '+side.toUpperCase();
          const value=document.createElement('strong');value.textContent=fresh&&Number.isFinite(pnl)?(pnl>=0?'+':'−')+'$'+(Math.abs(pnl)/100).toFixed(2):'WAITING FOR FRESH BID';value.style.cssText='display:block;font-size:22px;color:'+(pnl>=0?'#4ade80':'#fda4af');
          const detail=document.createElement('small');detail.textContent='ENTRY '+(Number.isFinite(Number(p.entryCents))?Number(p.entryCents).toFixed(1)+'¢':'—')+' · LIVE BID '+(fresh?bid.toFixed(1)+'¢':'—')+' · '+qty+' contracts';
          card.append(name,value,detail);accountList.append(card);
          if(fresh&&Number.isFinite(pnl)){totalCents+=pnl;valued++;}totalQty+=qty;
        }
        const total=document.createElement('p');total.textContent='TOTAL OPEN P&L '+(valued?(totalCents>=0?'+':'−')+'$'+(Math.abs(totalCents)/100).toFixed(2):'WAITING FOR LIVE BIDS')+' · '+totalQty+' contracts';accountList.append(total);
      }
    }catch(error){
      // A failed status read must not permanently disable START. The POST
      // endpoint performs its own owner, snapshot, risk and lock validation.
      forceStart.disabled=false;start.disabled=false;stop.disabled=true;liveState.textContent='● AUTO TRADING STATUS UNAVAILABLE';liveState.style.borderColor='#f59e0b';liveState.style.background='#78350f';
      actionStatus.textContent='STATUS UNAVAILABLE · '+error.message+' · Yellow FORCE START remains available; Netlify will validate the account before arming.';
      actionStatus.style.color='#fbbf24';
    }
  }
  async function protectionAction(action){
    const isStart=action==='protect-start',stopLive=action==='protect-stop'&&liveTraderEnabled;
    if((stop.disabled&&action==='protect-stop'&&!stopLive))return;
    if(isStart&&!window.confirm('START EXIT-ONLY PROTECTION? This manages verified existing positions; it does not open new trades.'))return;
    if(stopLive&&!window.confirm('STOP LIVE AUTO TRADING? New entries stop. Existing Kalshi positions are not automatically liquidated.'))return;
    if(!isStart&&!stopLive&&!window.confirm('STOP EXIT PROTECTION? Existing positions are not automatically liquidated.'))return;
    start.disabled=true;stop.disabled=true;
    actionStatus.textContent=isStart?'Starting exit-only position protection…':'Stopping live execution…';
    try{
      const endpoint=stopLive?'/.netlify/functions/netlify-auto-trader-control':'/.netlify/functions/kalshi-live-control';
      const serverAction=stopLive?'stop':action;
      const confirmation=isStart?'START_POSITION_PROTECTION':undefined;
      const response=await fetch(endpoint,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:serverAction,confirmation})});
      const data=await response.json();
      if(!response.ok)throw Error((data.error||'HTTP '+response.status)+(data.reason?' · '+data.reason:''));
      actionStatus.textContent=isStart?'🟢 EXIT-ONLY PROTECTION STARTED. Auto entries remain off.':'Live execution stopped. Existing positions were not liquidated.';
      actionStatus.style.color=isStart||stopLive?'#4ade80':'#fbbf24';
      await refreshProtectionButtons();
    }catch(error){actionStatus.textContent='ACTION FAILED: '+error.message;actionStatus.style.color='#fda4af';await refreshProtectionButtons();}
  }
  async function authenticateKalshi(){
    authenticate.disabled=true;
    actionStatus.textContent='CHECKING SAVED KALSHI CREDENTIALS · read-only authentication…';
    actionStatus.style.color='#bfdbfe';
    try{
      const statusResponse=await fetch('/.netlify/functions/kalshi-credentials',{credentials:'same-origin',cache:'no-store'});
      const status=await statusResponse.json();
      if(!statusResponse.ok)throw Error(status.error||'CREDENTIAL_STATUS_HTTP_'+statusResponse.status);
      if(!status.credentialsStored){
        throw Error(status.reason||'NO_ENCRYPTED_KALSHI_CREDENTIALS_SAVED · connect a newly generated Kalshi API key first.');
      }
      if(status.connected===true){
        actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
        actionStatus.style.color='#4ade80';
        return;
      }
      const response=await fetch('/.netlify/functions/kalshi-credentials',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'authenticate'})});
      const data=await response.json();
      if(!response.ok)throw Error(data.error||'KALSHI_AUTHENTICATION_FAILED');
      actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
      actionStatus.style.color='#4ade80';
    }catch(error){
      actionStatus.textContent='KALSHI AUTHENTICATION FAILED · '+error.message;
      actionStatus.style.color='#fda4af';
    }finally{authenticate.disabled=false;}
  }
  async function forceStartAutoTrading(){
    if(liveTraderEnabled){actionStatus.textContent='LIVE AUTO TRADING IS ALREADY ARMED · waiting for Pro Scalper signals.';actionStatus.style.color='#4ade80';return;}
    if(!window.confirm('FORCE START LIVE AUTO TRADING? It follows qualified Pro Scalper signals until STOP PROTECTION. Limits remain $1/order, $5 daily spend, $3 daily loss, one open position, $5 maximum exposure.'))return;
    forceStart.disabled=true;start.disabled=true;stop.disabled=true;
    actionStatus.textContent='VERIFYING KALSHI ACCOUNT · checking positions, risk limits and execution lock…';
    const postControl=async(action,extra={})=>{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
      const data=await response.json();
      if(!response.ok){const error=new Error(data.error||'HTTP '+response.status);error.code=data.error||'HTTP_'+response.status;error.detail=data.reason||null;throw error;}
      return data;
    };
    try{
      let data;
      try{
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }catch(firstError){
        const recoverable=['STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED','SETTLEMENT_MISMATCH','SETTLEMENT_REVENUE_MISMATCH'].includes(firstError.code);
        if(!recoverable)throw firstError;
        actionStatus.textContent='SAFE RECOVERY · checking Kalshi positions and resting orders before clearing stale bot history…';
        const flat=await postControl('force-flat-check');
        if(flat.verifiedFlat!==true)throw firstError;
        actionStatus.textContent='ACCOUNT VERIFIED FLAT · retrying FORCE START…';
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }
      actionStatus.textContent='🟢 LIVE AUTO TRADING ARMED · '+(data.status||'ARMED_WAITING')+' · stays on until STOP PROTECTION.';
      actionStatus.style.color='#4ade80';
    }catch(error){actionStatus.textContent='FORCE START FAILED · '+error.code+(error.detail?' · '+error.detail:'')+(error.message!==error.code?' · '+error.message:'');actionStatus.style.color='#fda4af';}
    await refreshProtectionButtons();
  }
  authenticate.addEventListener('click',authenticateKalshi);
  forceStart.addEventListener('click',forceStartAutoTrading);
  start.addEventListener('click',()=>protectionAction('protect-start'));
  stop.addEventListener('click',()=>protectionAction('protect-stop'));
  refreshProtectionButtons();setInterval(refreshProtectionButtons,60000);
  return panel;
}
function renderManualPositionPanel(){
 const panel=mountManualPositionPanel();if(!panel)return;
 repaintNetlifyBotTradeView();
 const status=$('btManualPositionStatus'),list=$('btManualPositionRows');
 const positions=readManualPositionsForPanel(),entries=Object.entries(positions).filter(([,p])=>p&&typeof p==='object');
 list.replaceChildren();
 const fresh=Number.isFinite(latestPositionQuoteAt)&&Date.now()-latestPositionQuoteAt>=0&&Date.now()-latestPositionQuoteAt<=15000;
 status.textContent=fresh?'● Kalshi quote feed updating · last batch '+Math.max(0,Math.floor((Date.now()-latestPositionQuoteAt)/1000))+'s ago':'⚠ Kalshi quote feed stale or unavailable · no current exit valuation';
 status.style.color=fresh?'#4ade80':'#fbbf24';
 let aggregatePnl=0,valuedPositions=0;
 if(!entries.length){const empty=document.createElement('p');empty.textContent='No local browser entries. Your actual Kalshi account positions are displayed above.';empty.style.fontSize='13px';list.append(empty);}
 for(const [asset,p] of entries){
  const card=document.createElement('article');card.style.cssText='padding:11px;margin:8px 0;border:1px solid #475569;border-radius:10px;background:#0b1220';
  const side=String(p.side||'').toLowerCase(),market=latestPositionQuotes.find(row=>row.asset===asset)?.market;
  const advice=positionAdvice(p,market,latestPositionQuoteAt,engineSignals.find(sig=>sig.asset===asset));
  const bid=market&&market.ticker===p.ticker?price(market,side==='up'?'yes_bid':'no_bid'):NaN;
  const bidFresh=fresh&&market?.ticker===p.ticker&&Number.isFinite(bid)&&bid>0;
  const entry=Number(p.entry),qty=Number(p.qty)||1,fees=Number(p.fees)||0;
  const estimated=bidFresh&&Number.isFinite(entry)?(bid-entry)*qty/100-fees:NaN;
  if(Number.isFinite(estimated)){aggregatePnl+=estimated;valuedPositions++;}
  const title=document.createElement('strong');title.textContent=asset+' · '+String(p.side||'').toUpperCase()+' · '+(p.ticker||'Contract not matched');title.style.cssText='display:block;font-size:14px';
  const pnl=document.createElement('div');pnl.style.cssText='margin:9px 0;padding:10px 12px;border:2px solid '+(Number.isFinite(estimated)?(estimated>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:12px;background:'+(Number.isFinite(estimated)?(estimated>=0?'#052e16':'#450a0a'):'#172033');
  const pnlLabel=document.createElement('span');pnlLabel.textContent='LIVE P&L';pnlLabel.style.cssText='display:block;font-size:11px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
  const pnlValue=document.createElement('strong');const pnlText=Number.isFinite(estimated)?((estimated>=0?'+':'−')+'$'+Math.abs(estimated).toFixed(2)):'—';pnlValue.textContent=pnlText;pnlValue.style.cssText='display:block;font-size:clamp(28px,5vw,40px);line-height:1.05;font-weight:1000;color:'+(Number.isFinite(estimated)?(estimated>=0?'#4ade80':'#fda4af'):'#cbd5e1');
  const pnlNote=document.createElement('small');pnlNote.textContent=bidFresh?'estimated at executable Kalshi bid · fees included':'waiting for fresh matching Kalshi bid';pnlNote.style.cssText='font-size:10px;color:#cbd5e1';
  pnl.append(pnlLabel,pnlValue,pnlNote);
  const quote=document.createElement('div');quote.style.cssText='margin-top:7px;font-size:13px;line-height:1.55';
  quote.textContent='ENTRY '+(Number.isFinite(entry)?entry.toFixed(1)+'¢':'—')+' · LIVE EXIT BID '+(bidFresh?bid.toFixed(1)+'¢':'STALE / NO MATCH')+' · QTY '+qty+' · quote age '+(bidFresh?Math.floor((Date.now()-latestPositionQuoteAt)/1000)+'s':'unverified');
  const decision=document.createElement('div');decision.style.cssText='margin-top:8px;padding:8px;border-radius:8px;font-weight:900;font-size:14px;background:#1e293b';
  const exitReady=bidFresh&&advice?.exit===true;decision.textContent=!bidFresh?'WAIT · LIVE BID NOT VERIFIED':advice?.action||'HOLD';decision.style.color=exitReady?'#fb7185':!bidFresh?'#fbbf24':'#a7f3d0';
  const explanation=document.createElement('small');explanation.style.cssText='display:block;margin-top:5px;font-size:11px;line-height:1.45;opacity:.9';
  explanation.textContent=exitReady?'EXIT SIGNAL · NOT EXECUTED BY THIS BROWSER TRACKER. '+(advice.reason||''):(advice?.reason||'Waiting for a fresh matching Kalshi bid.');
  card.append(title,pnl,quote,decision,explanation);list.append(card);
 }
 const total=document.createElement('div');total.style.cssText='margin:0 0 12px;padding:13px;border:2px solid '+(valuedPositions?(aggregatePnl>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:14px;background:'+(valuedPositions?(aggregatePnl>=0?'#052e16':'#450a0a'):'#172033');
 const totalLabel=document.createElement('div');totalLabel.textContent='TOTAL OPEN POSITION P&L';totalLabel.style.cssText='font-size:12px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
 const totalValue=document.createElement('strong');totalValue.textContent=valuedPositions?(aggregatePnl>=0?'+':'−')+'$'+Math.abs(aggregatePnl).toFixed(2):'—';totalValue.style.cssText='display:block;margin:3px 0;font-size:clamp(34px,6vw,48px);line-height:1.05;font-weight:1000;color:'+(valuedPositions?(aggregatePnl>=0?'#4ade80':'#fda4af'):'#cbd5e1');
 const totalNote=document.createElement('small');totalNote.textContent=valuedPositions?valuedPositions+' browser-tracked position(s) with fresh matching bids':'No browser-tracked position with a fresh matching bid';totalNote.style.cssText='font-size:10px;color:#cbd5e1';
 total.append(totalLabel,totalValue,totalNote);list.prepend(total);
 const history=readManualExitHistory();
 if(history.length){const heading=document.createElement('strong');heading.textContent='RECENT RECORDED EXITS';heading.style.cssText='display:block;margin:12px 0 5px;font-size:12px';list.append(heading);
  for(const item of history.slice(-5).reverse()){const row=document.createElement('small');row.style.cssText='display:block;padding:5px 0;border-top:1px solid #334155;font-size:11px';
   row.textContent=item.asset+' '+String(item.side).toUpperCase()+' · '+item.ticker+' · exit '+Number(item.exitCents).toFixed(1)+'¢ · '+(Number(item.pnl)>=0?'+':'−')+'$'+Math.abs(Number(item.pnl)).toFixed(2)+' · '+new Date(item.closedAt).toLocaleTimeString()+' · USER-REPORTED, NOT EXCHANGE-VERIFIED';list.append(row);}
 }
}
window.addEventListener('banktrades:premium-contracts',renderManualPositionPanel);
window.addEventListener('storage',event=>{if(event.key==='banktrades:manual-positions:v1'||event.key===manualExitHistoryKey)renderManualPositionPanel();});
document.addEventListener('DOMContentLoaded',renderManualPositionPanel);
setInterval(()=>{if(!document.hidden)renderManualPositionPanel()},1000);
})()
+(cents/100).toFixed(2)+' per Pro Scalper trade…';
    try{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'set-entry-amount',amountCents:cents})});
      const data=await response.json();if(!response.ok)throw Error(data.error||'HTTP_'+response.status);
      if(note)note.textContent='SAVED · 
    forceStart.disabled=true;start.disabled=true;stop.disabled=true;
    actionStatus.textContent='VERIFYING KALSHI ACCOUNT · checking positions, risk limits and execution lock…';
    const postControl=async(action,extra={})=>{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
      const data=await response.json();
      if(!response.ok){const error=new Error(data.error||'HTTP '+response.status);error.code=data.error||'HTTP_'+response.status;error.detail=data.reason||null;throw error;}
      return data;
    };
    try{
      let data;
      try{
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }catch(firstError){
        const recoverable=['STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED','SETTLEMENT_MISMATCH','SETTLEMENT_REVENUE_MISMATCH'].includes(firstError.code);
        if(!recoverable)throw firstError;
        actionStatus.textContent='SAFE RECOVERY · checking Kalshi positions and resting orders before clearing stale bot history…';
        const flat=await postControl('force-flat-check');
        if(flat.verifiedFlat!==true)throw firstError;
        actionStatus.textContent='ACCOUNT VERIFIED FLAT · retrying FORCE START…';
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }
      actionStatus.textContent='🟢 LIVE AUTO TRADING ARMED · '+(data.status||'ARMED_WAITING')+' · stays on until STOP PROTECTION.';
      actionStatus.style.color='#4ade80';
    }catch(error){actionStatus.textContent='FORCE START FAILED · '+error.code+(error.detail?' · '+error.detail:'')+(error.message!==error.code?' · '+error.message:'');actionStatus.style.color='#fda4af';}
    await refreshProtectionButtons();
  }
  authenticate.addEventListener('click',authenticateKalshi);
  forceStart.addEventListener('click',forceStartAutoTrading);
  start.addEventListener('click',()=>protectionAction('protect-start'));
  stop.addEventListener('click',()=>protectionAction('protect-stop'));
  refreshProtectionButtons();setInterval(refreshProtectionButtons,60000);
  return panel;
}
function renderManualPositionPanel(){
 const panel=mountManualPositionPanel();if(!panel)return;
 repaintNetlifyBotTradeView();
 const status=$('btManualPositionStatus'),list=$('btManualPositionRows');
 const positions=readManualPositionsForPanel(),entries=Object.entries(positions).filter(([,p])=>p&&typeof p==='object');
 list.replaceChildren();
 const fresh=Number.isFinite(latestPositionQuoteAt)&&Date.now()-latestPositionQuoteAt>=0&&Date.now()-latestPositionQuoteAt<=15000;
 status.textContent=fresh?'● Kalshi quote feed updating · last batch '+Math.max(0,Math.floor((Date.now()-latestPositionQuoteAt)/1000))+'s ago':'⚠ Kalshi quote feed stale or unavailable · no current exit valuation';
 status.style.color=fresh?'#4ade80':'#fbbf24';
 let aggregatePnl=0,valuedPositions=0;
 if(!entries.length){const empty=document.createElement('p');empty.textContent='No local browser entries. Your actual Kalshi account positions are displayed above.';empty.style.fontSize='13px';list.append(empty);}
 for(const [asset,p] of entries){
  const card=document.createElement('article');card.style.cssText='padding:11px;margin:8px 0;border:1px solid #475569;border-radius:10px;background:#0b1220';
  const side=String(p.side||'').toLowerCase(),market=latestPositionQuotes.find(row=>row.asset===asset)?.market;
  const advice=positionAdvice(p,market,latestPositionQuoteAt,engineSignals.find(sig=>sig.asset===asset));
  const bid=market&&market.ticker===p.ticker?price(market,side==='up'?'yes_bid':'no_bid'):NaN;
  const bidFresh=fresh&&market?.ticker===p.ticker&&Number.isFinite(bid)&&bid>0;
  const entry=Number(p.entry),qty=Number(p.qty)||1,fees=Number(p.fees)||0;
  const estimated=bidFresh&&Number.isFinite(entry)?(bid-entry)*qty/100-fees:NaN;
  if(Number.isFinite(estimated)){aggregatePnl+=estimated;valuedPositions++;}
  const title=document.createElement('strong');title.textContent=asset+' · '+String(p.side||'').toUpperCase()+' · '+(p.ticker||'Contract not matched');title.style.cssText='display:block;font-size:14px';
  const pnl=document.createElement('div');pnl.style.cssText='margin:9px 0;padding:10px 12px;border:2px solid '+(Number.isFinite(estimated)?(estimated>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:12px;background:'+(Number.isFinite(estimated)?(estimated>=0?'#052e16':'#450a0a'):'#172033');
  const pnlLabel=document.createElement('span');pnlLabel.textContent='LIVE P&L';pnlLabel.style.cssText='display:block;font-size:11px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
  const pnlValue=document.createElement('strong');const pnlText=Number.isFinite(estimated)?((estimated>=0?'+':'−')+'$'+Math.abs(estimated).toFixed(2)):'—';pnlValue.textContent=pnlText;pnlValue.style.cssText='display:block;font-size:clamp(28px,5vw,40px);line-height:1.05;font-weight:1000;color:'+(Number.isFinite(estimated)?(estimated>=0?'#4ade80':'#fda4af'):'#cbd5e1');
  const pnlNote=document.createElement('small');pnlNote.textContent=bidFresh?'estimated at executable Kalshi bid · fees included':'waiting for fresh matching Kalshi bid';pnlNote.style.cssText='font-size:10px;color:#cbd5e1';
  pnl.append(pnlLabel,pnlValue,pnlNote);
  const quote=document.createElement('div');quote.style.cssText='margin-top:7px;font-size:13px;line-height:1.55';
  quote.textContent='ENTRY '+(Number.isFinite(entry)?entry.toFixed(1)+'¢':'—')+' · LIVE EXIT BID '+(bidFresh?bid.toFixed(1)+'¢':'STALE / NO MATCH')+' · QTY '+qty+' · quote age '+(bidFresh?Math.floor((Date.now()-latestPositionQuoteAt)/1000)+'s':'unverified');
  const decision=document.createElement('div');decision.style.cssText='margin-top:8px;padding:8px;border-radius:8px;font-weight:900;font-size:14px;background:#1e293b';
  const exitReady=bidFresh&&advice?.exit===true;decision.textContent=!bidFresh?'WAIT · LIVE BID NOT VERIFIED':advice?.action||'HOLD';decision.style.color=exitReady?'#fb7185':!bidFresh?'#fbbf24':'#a7f3d0';
  const explanation=document.createElement('small');explanation.style.cssText='display:block;margin-top:5px;font-size:11px;line-height:1.45;opacity:.9';
  explanation.textContent=exitReady?'EXIT SIGNAL · NOT EXECUTED BY THIS BROWSER TRACKER. '+(advice.reason||''):(advice?.reason||'Waiting for a fresh matching Kalshi bid.');
  card.append(title,pnl,quote,decision,explanation);list.append(card);
 }
 const total=document.createElement('div');total.style.cssText='margin:0 0 12px;padding:13px;border:2px solid '+(valuedPositions?(aggregatePnl>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:14px;background:'+(valuedPositions?(aggregatePnl>=0?'#052e16':'#450a0a'):'#172033');
 const totalLabel=document.createElement('div');totalLabel.textContent='TOTAL OPEN POSITION P&L';totalLabel.style.cssText='font-size:12px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
 const totalValue=document.createElement('strong');totalValue.textContent=valuedPositions?(aggregatePnl>=0?'+':'−')+'$'+Math.abs(aggregatePnl).toFixed(2):'—';totalValue.style.cssText='display:block;margin:3px 0;font-size:clamp(34px,6vw,48px);line-height:1.05;font-weight:1000;color:'+(valuedPositions?(aggregatePnl>=0?'#4ade80':'#fda4af'):'#cbd5e1');
 const totalNote=document.createElement('small');totalNote.textContent=valuedPositions?valuedPositions+' browser-tracked position(s) with fresh matching bids':'No browser-tracked position with a fresh matching bid';totalNote.style.cssText='font-size:10px;color:#cbd5e1';
 total.append(totalLabel,totalValue,totalNote);list.prepend(total);
 const history=readManualExitHistory();
 if(history.length){const heading=document.createElement('strong');heading.textContent='RECENT RECORDED EXITS';heading.style.cssText='display:block;margin:12px 0 5px;font-size:12px';list.append(heading);
  for(const item of history.slice(-5).reverse()){const row=document.createElement('small');row.style.cssText='display:block;padding:5px 0;border-top:1px solid #334155;font-size:11px';
   row.textContent=item.asset+' '+String(item.side).toUpperCase()+' · '+item.ticker+' · exit '+Number(item.exitCents).toFixed(1)+'¢ · '+(Number(item.pnl)>=0?'+':'−')+'$'+Math.abs(Number(item.pnl)).toFixed(2)+' · '+new Date(item.closedAt).toLocaleTimeString()+' · USER-REPORTED, NOT EXCHANGE-VERIFIED';list.append(row);}
 }
}
window.addEventListener('banktrades:premium-contracts',renderManualPositionPanel);
window.addEventListener('storage',event=>{if(event.key==='banktrades:manual-positions:v1'||event.key===manualExitHistoryKey)renderManualPositionPanel();});
document.addEventListener('DOMContentLoaded',renderManualPositionPanel);
setInterval(()=>{if(!document.hidden)renderManualPositionPanel()},1000);
})()
+(savedCents/100).toFixed(2)+' · daily spend, loss and exposure limits still apply.';
      const fullLive=live.enabled===true,protectionOnly=d.enabled===true&&d.protectionOnly===true;
      liveTraderEnabled=fullLive;
      forceStart.disabled=false;start.disabled=false;stop.disabled=!fullLive&&!protectionOnly&&!d.busy;
      liveState.textContent=fullLive?'● LIVE · AUTO TRADING ARMED':protectionOnly?'● EXIT-ONLY PROTECTION ARMED':'● AUTO TRADING NOT ARMED';
      liveState.style.borderColor=fullLive||protectionOnly?'#22c55e':'#f59e0b';liveState.style.background=fullLive||protectionOnly?'#14532d':'#78350f';liveState.style.animation=fullLive?'bt-live-pulse 1.1s ease-in-out infinite':'none';
      forceStart.textContent=fullLive?'⚡ AUTO TRADING ARMED':'⚡ FORCE START AUTO TRADING';
      forceStart.style.opacity=fullLive?'.85':'1';
      actionStatus.textContent=fullLive
        ?'🟢 LIVE · NETLIFY AUTO TRADER ARMED · '+(live.heartbeat?.status||'WAITING FOR SIGNAL').replaceAll('_',' ')
        :live.schedulerHeartbeat?.status==='FAILED'?'NETLIFY SCHEDULER ERROR · '+String(live.schedulerHeartbeat.reason||'UNKNOWN').replaceAll('_',' ')
        :protectionOnly?'EXIT-ONLY PROTECTION IS ARMED · use yellow FORCE START AUTO TRADING to enable Pro Scalper entries.':'Yellow FORCE START AUTO TRADING arms Pro Scalper. Green START PROTECTION only protects existing positions.';
      actionStatus.style.color=fullLive||protectionOnly?'#4ade80':'#cbd5e1';
      accountList.replaceChildren();
      if(d.manualPositionsError){
        const err=document.createElement('small');err.textContent='Kalshi position read unavailable: '+d.manualPositionsError;err.style.color='#fbbf24';accountList.append(err);
      }else if(!Array.isArray(d.manualPositions)||!d.manualPositions.length){
        const empty=document.createElement('small');empty.textContent='No open Kalshi positions detected. Live auto trading can still be armed; the account will be checked again automatically.';empty.style.cssText='display:block;padding:9px;border:1px solid #334155;border-radius:9px;color:#cbd5e1';accountList.append(empty);
      }else{
        let totalCents=0,valued=0,totalQty=0;
        for(const p of d.manualPositions){
          const side=String(p.side||'').toLowerCase(),bid=Number(p.bidCents),qty=Number(p.qty)||0,pnl=Number(p.estimatedPnlCents);
          const fresh=Number.isFinite(p.quoteAt)&&Date.now()-p.quoteAt>=0&&Date.now()-p.quoteAt<=15000&&Number.isFinite(bid)&&bid>0;
          const card=document.createElement('div');card.style.cssText='margin:8px 0;padding:10px;border:1px solid #475569;border-radius:10px;background:#0b1220';
          const name=document.createElement('strong');name.textContent=p.ticker+' · '+side.toUpperCase();
          const value=document.createElement('strong');value.textContent=fresh&&Number.isFinite(pnl)?(pnl>=0?'+':'−')+'$'+(Math.abs(pnl)/100).toFixed(2):'WAITING FOR FRESH BID';value.style.cssText='display:block;font-size:22px;color:'+(pnl>=0?'#4ade80':'#fda4af');
          const detail=document.createElement('small');detail.textContent='ENTRY '+(Number.isFinite(Number(p.entryCents))?Number(p.entryCents).toFixed(1)+'¢':'—')+' · LIVE BID '+(fresh?bid.toFixed(1)+'¢':'—')+' · '+qty+' contracts';
          card.append(name,value,detail);accountList.append(card);
          if(fresh&&Number.isFinite(pnl)){totalCents+=pnl;valued++;}totalQty+=qty;
        }
        const total=document.createElement('p');total.textContent='TOTAL OPEN P&L '+(valued?(totalCents>=0?'+':'−')+'$'+(Math.abs(totalCents)/100).toFixed(2):'WAITING FOR LIVE BIDS')+' · '+totalQty+' contracts';accountList.append(total);
      }
    }catch(error){
      // A failed status read must not permanently disable START. The POST
      // endpoint performs its own owner, snapshot, risk and lock validation.
      forceStart.disabled=false;start.disabled=false;stop.disabled=true;liveState.textContent='● AUTO TRADING STATUS UNAVAILABLE';liveState.style.borderColor='#f59e0b';liveState.style.background='#78350f';
      actionStatus.textContent='STATUS UNAVAILABLE · '+error.message+' · Yellow FORCE START remains available; Netlify will validate the account before arming.';
      actionStatus.style.color='#fbbf24';
    }
  }
  async function protectionAction(action){
    const isStart=action==='protect-start',stopLive=action==='protect-stop'&&liveTraderEnabled;
    if((stop.disabled&&action==='protect-stop'&&!stopLive))return;
    if(isStart&&!window.confirm('START EXIT-ONLY PROTECTION? This manages verified existing positions; it does not open new trades.'))return;
    if(stopLive&&!window.confirm('STOP LIVE AUTO TRADING? New entries stop. Existing Kalshi positions are not automatically liquidated.'))return;
    if(!isStart&&!stopLive&&!window.confirm('STOP EXIT PROTECTION? Existing positions are not automatically liquidated.'))return;
    start.disabled=true;stop.disabled=true;
    actionStatus.textContent=isStart?'Starting exit-only position protection…':'Stopping live execution…';
    try{
      const endpoint=stopLive?'/.netlify/functions/netlify-auto-trader-control':'/.netlify/functions/kalshi-live-control';
      const serverAction=stopLive?'stop':action;
      const confirmation=isStart?'START_POSITION_PROTECTION':undefined;
      const response=await fetch(endpoint,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:serverAction,confirmation})});
      const data=await response.json();
      if(!response.ok)throw Error((data.error||'HTTP '+response.status)+(data.reason?' · '+data.reason:''));
      actionStatus.textContent=isStart?'🟢 EXIT-ONLY PROTECTION STARTED. Auto entries remain off.':'Live execution stopped. Existing positions were not liquidated.';
      actionStatus.style.color=isStart||stopLive?'#4ade80':'#fbbf24';
      await refreshProtectionButtons();
    }catch(error){actionStatus.textContent='ACTION FAILED: '+error.message;actionStatus.style.color='#fda4af';await refreshProtectionButtons();}
  }
  async function authenticateKalshi(){
    authenticate.disabled=true;
    actionStatus.textContent='CHECKING SAVED KALSHI CREDENTIALS · read-only authentication…';
    actionStatus.style.color='#bfdbfe';
    try{
      const statusResponse=await fetch('/.netlify/functions/kalshi-credentials',{credentials:'same-origin',cache:'no-store'});
      const status=await statusResponse.json();
      if(!statusResponse.ok)throw Error(status.error||'CREDENTIAL_STATUS_HTTP_'+statusResponse.status);
      if(!status.credentialsStored){
        throw Error(status.reason||'NO_ENCRYPTED_KALSHI_CREDENTIALS_SAVED · connect a newly generated Kalshi API key first.');
      }
      if(status.connected===true){
        actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
        actionStatus.style.color='#4ade80';
        return;
      }
      const response=await fetch('/.netlify/functions/kalshi-credentials',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'authenticate'})});
      const data=await response.json();
      if(!response.ok)throw Error(data.error||'KALSHI_AUTHENTICATION_FAILED');
      actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
      actionStatus.style.color='#4ade80';
    }catch(error){
      actionStatus.textContent='KALSHI AUTHENTICATION FAILED · '+error.message;
      actionStatus.style.color='#fda4af';
    }finally{authenticate.disabled=false;}
  }
  async function forceStartAutoTrading(){
    if(liveTraderEnabled){actionStatus.textContent='LIVE AUTO TRADING IS ALREADY ARMED · waiting for Pro Scalper signals.';actionStatus.style.color='#4ade80';return;}
    if(!window.confirm('FORCE START LIVE AUTO TRADING? It follows qualified Pro Scalper signals until STOP PROTECTION. Limits remain $1/order, $5 daily spend, $3 daily loss, one open position, $5 maximum exposure.'))return;
    forceStart.disabled=true;start.disabled=true;stop.disabled=true;
    actionStatus.textContent='VERIFYING KALSHI ACCOUNT · checking positions, risk limits and execution lock…';
    const postControl=async(action,extra={})=>{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
      const data=await response.json();
      if(!response.ok){const error=new Error(data.error||'HTTP '+response.status);error.code=data.error||'HTTP_'+response.status;error.detail=data.reason||null;throw error;}
      return data;
    };
    try{
      let data;
      try{
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }catch(firstError){
        const recoverable=['STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED','SETTLEMENT_MISMATCH','SETTLEMENT_REVENUE_MISMATCH'].includes(firstError.code);
        if(!recoverable)throw firstError;
        actionStatus.textContent='SAFE RECOVERY · checking Kalshi positions and resting orders before clearing stale bot history…';
        const flat=await postControl('force-flat-check');
        if(flat.verifiedFlat!==true)throw firstError;
        actionStatus.textContent='ACCOUNT VERIFIED FLAT · retrying FORCE START…';
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }
      actionStatus.textContent='🟢 LIVE AUTO TRADING ARMED · '+(data.status||'ARMED_WAITING')+' · stays on until STOP PROTECTION.';
      actionStatus.style.color='#4ade80';
    }catch(error){actionStatus.textContent='FORCE START FAILED · '+error.code+(error.detail?' · '+error.detail:'')+(error.message!==error.code?' · '+error.message:'');actionStatus.style.color='#fda4af';}
    await refreshProtectionButtons();
  }
  authenticate.addEventListener('click',authenticateKalshi);
  forceStart.addEventListener('click',forceStartAutoTrading);
  start.addEventListener('click',()=>protectionAction('protect-start'));
  stop.addEventListener('click',()=>protectionAction('protect-stop'));
  refreshProtectionButtons();setInterval(refreshProtectionButtons,60000);
  return panel;
}
function renderManualPositionPanel(){
 const panel=mountManualPositionPanel();if(!panel)return;
 repaintNetlifyBotTradeView();
 const status=$('btManualPositionStatus'),list=$('btManualPositionRows');
 const positions=readManualPositionsForPanel(),entries=Object.entries(positions).filter(([,p])=>p&&typeof p==='object');
 list.replaceChildren();
 const fresh=Number.isFinite(latestPositionQuoteAt)&&Date.now()-latestPositionQuoteAt>=0&&Date.now()-latestPositionQuoteAt<=15000;
 status.textContent=fresh?'● Kalshi quote feed updating · last batch '+Math.max(0,Math.floor((Date.now()-latestPositionQuoteAt)/1000))+'s ago':'⚠ Kalshi quote feed stale or unavailable · no current exit valuation';
 status.style.color=fresh?'#4ade80':'#fbbf24';
 let aggregatePnl=0,valuedPositions=0;
 if(!entries.length){const empty=document.createElement('p');empty.textContent='No local browser entries. Your actual Kalshi account positions are displayed above.';empty.style.fontSize='13px';list.append(empty);}
 for(const [asset,p] of entries){
  const card=document.createElement('article');card.style.cssText='padding:11px;margin:8px 0;border:1px solid #475569;border-radius:10px;background:#0b1220';
  const side=String(p.side||'').toLowerCase(),market=latestPositionQuotes.find(row=>row.asset===asset)?.market;
  const advice=positionAdvice(p,market,latestPositionQuoteAt,engineSignals.find(sig=>sig.asset===asset));
  const bid=market&&market.ticker===p.ticker?price(market,side==='up'?'yes_bid':'no_bid'):NaN;
  const bidFresh=fresh&&market?.ticker===p.ticker&&Number.isFinite(bid)&&bid>0;
  const entry=Number(p.entry),qty=Number(p.qty)||1,fees=Number(p.fees)||0;
  const estimated=bidFresh&&Number.isFinite(entry)?(bid-entry)*qty/100-fees:NaN;
  if(Number.isFinite(estimated)){aggregatePnl+=estimated;valuedPositions++;}
  const title=document.createElement('strong');title.textContent=asset+' · '+String(p.side||'').toUpperCase()+' · '+(p.ticker||'Contract not matched');title.style.cssText='display:block;font-size:14px';
  const pnl=document.createElement('div');pnl.style.cssText='margin:9px 0;padding:10px 12px;border:2px solid '+(Number.isFinite(estimated)?(estimated>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:12px;background:'+(Number.isFinite(estimated)?(estimated>=0?'#052e16':'#450a0a'):'#172033');
  const pnlLabel=document.createElement('span');pnlLabel.textContent='LIVE P&L';pnlLabel.style.cssText='display:block;font-size:11px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
  const pnlValue=document.createElement('strong');const pnlText=Number.isFinite(estimated)?((estimated>=0?'+':'−')+'$'+Math.abs(estimated).toFixed(2)):'—';pnlValue.textContent=pnlText;pnlValue.style.cssText='display:block;font-size:clamp(28px,5vw,40px);line-height:1.05;font-weight:1000;color:'+(Number.isFinite(estimated)?(estimated>=0?'#4ade80':'#fda4af'):'#cbd5e1');
  const pnlNote=document.createElement('small');pnlNote.textContent=bidFresh?'estimated at executable Kalshi bid · fees included':'waiting for fresh matching Kalshi bid';pnlNote.style.cssText='font-size:10px;color:#cbd5e1';
  pnl.append(pnlLabel,pnlValue,pnlNote);
  const quote=document.createElement('div');quote.style.cssText='margin-top:7px;font-size:13px;line-height:1.55';
  quote.textContent='ENTRY '+(Number.isFinite(entry)?entry.toFixed(1)+'¢':'—')+' · LIVE EXIT BID '+(bidFresh?bid.toFixed(1)+'¢':'STALE / NO MATCH')+' · QTY '+qty+' · quote age '+(bidFresh?Math.floor((Date.now()-latestPositionQuoteAt)/1000)+'s':'unverified');
  const decision=document.createElement('div');decision.style.cssText='margin-top:8px;padding:8px;border-radius:8px;font-weight:900;font-size:14px;background:#1e293b';
  const exitReady=bidFresh&&advice?.exit===true;decision.textContent=!bidFresh?'WAIT · LIVE BID NOT VERIFIED':advice?.action||'HOLD';decision.style.color=exitReady?'#fb7185':!bidFresh?'#fbbf24':'#a7f3d0';
  const explanation=document.createElement('small');explanation.style.cssText='display:block;margin-top:5px;font-size:11px;line-height:1.45;opacity:.9';
  explanation.textContent=exitReady?'EXIT SIGNAL · NOT EXECUTED BY THIS BROWSER TRACKER. '+(advice.reason||''):(advice?.reason||'Waiting for a fresh matching Kalshi bid.');
  card.append(title,pnl,quote,decision,explanation);list.append(card);
 }
 const total=document.createElement('div');total.style.cssText='margin:0 0 12px;padding:13px;border:2px solid '+(valuedPositions?(aggregatePnl>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:14px;background:'+(valuedPositions?(aggregatePnl>=0?'#052e16':'#450a0a'):'#172033');
 const totalLabel=document.createElement('div');totalLabel.textContent='TOTAL OPEN POSITION P&L';totalLabel.style.cssText='font-size:12px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
 const totalValue=document.createElement('strong');totalValue.textContent=valuedPositions?(aggregatePnl>=0?'+':'−')+'$'+Math.abs(aggregatePnl).toFixed(2):'—';totalValue.style.cssText='display:block;margin:3px 0;font-size:clamp(34px,6vw,48px);line-height:1.05;font-weight:1000;color:'+(valuedPositions?(aggregatePnl>=0?'#4ade80':'#fda4af'):'#cbd5e1');
 const totalNote=document.createElement('small');totalNote.textContent=valuedPositions?valuedPositions+' browser-tracked position(s) with fresh matching bids':'No browser-tracked position with a fresh matching bid';totalNote.style.cssText='font-size:10px;color:#cbd5e1';
 total.append(totalLabel,totalValue,totalNote);list.prepend(total);
 const history=readManualExitHistory();
 if(history.length){const heading=document.createElement('strong');heading.textContent='RECENT RECORDED EXITS';heading.style.cssText='display:block;margin:12px 0 5px;font-size:12px';list.append(heading);
  for(const item of history.slice(-5).reverse()){const row=document.createElement('small');row.style.cssText='display:block;padding:5px 0;border-top:1px solid #334155;font-size:11px';
   row.textContent=item.asset+' '+String(item.side).toUpperCase()+' · '+item.ticker+' · exit '+Number(item.exitCents).toFixed(1)+'¢ · '+(Number(item.pnl)>=0?'+':'−')+'$'+Math.abs(Number(item.pnl)).toFixed(2)+' · '+new Date(item.closedAt).toLocaleTimeString()+' · USER-REPORTED, NOT EXCHANGE-VERIFIED';list.append(row);}
 }
}
window.addEventListener('banktrades:premium-contracts',renderManualPositionPanel);
window.addEventListener('storage',event=>{if(event.key==='banktrades:manual-positions:v1'||event.key===manualExitHistoryKey)renderManualPositionPanel();});
document.addEventListener('DOMContentLoaded',renderManualPositionPanel);
setInterval(()=>{if(!document.hidden)renderManualPositionPanel()},1000);
})()
+(data.limits.entryAmountCents/100).toFixed(2)+' per trade. Existing daily and exposure limits remain active.';
    }catch(error){if(note)note.textContent='SAVE FAILED · '+error.message;}
    finally{button.disabled=false;}
  }
  async function forceStartAutoTrading(){
    if(liveTraderEnabled){actionStatus.textContent='LIVE AUTO TRADING IS ALREADY ARMED · waiting for Pro Scalper signals.';actionStatus.style.color='#4ade80';return;}
    const amount=Number($('btLiveEntryAmount')?.value);
    if(!Number.isFinite(amount)||amount<0.01||amount>100){actionStatus.textContent='ENTER A VALID PER-TRADE AMOUNT ($0.01–$100) AND SAVE IT FIRST.';actionStatus.style.color='#fbbf24';return;}
    if(!window.confirm('START LIVE AUTO TRADING? It follows qualified Pro Scalper signals. Per-trade amount: 
    forceStart.disabled=true;start.disabled=true;stop.disabled=true;
    actionStatus.textContent='VERIFYING KALSHI ACCOUNT · checking positions, risk limits and execution lock…';
    const postControl=async(action,extra={})=>{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
      const data=await response.json();
      if(!response.ok){const error=new Error(data.error||'HTTP '+response.status);error.code=data.error||'HTTP_'+response.status;error.detail=data.reason||null;throw error;}
      return data;
    };
    try{
      let data;
      try{
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }catch(firstError){
        const recoverable=['STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED','SETTLEMENT_MISMATCH','SETTLEMENT_REVENUE_MISMATCH'].includes(firstError.code);
        if(!recoverable)throw firstError;
        actionStatus.textContent='SAFE RECOVERY · checking Kalshi positions and resting orders before clearing stale bot history…';
        const flat=await postControl('force-flat-check');
        if(flat.verifiedFlat!==true)throw firstError;
        actionStatus.textContent='ACCOUNT VERIFIED FLAT · retrying FORCE START…';
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }
      actionStatus.textContent='🟢 LIVE AUTO TRADING ARMED · '+(data.status||'ARMED_WAITING')+' · stays on until STOP PROTECTION.';
      actionStatus.style.color='#4ade80';
    }catch(error){actionStatus.textContent='FORCE START FAILED · '+error.code+(error.detail?' · '+error.detail:'')+(error.message!==error.code?' · '+error.message:'');actionStatus.style.color='#fda4af';}
    await refreshProtectionButtons();
  }
  authenticate.addEventListener('click',authenticateKalshi);
  forceStart.addEventListener('click',forceStartAutoTrading);
  start.addEventListener('click',()=>protectionAction('protect-start'));
  stop.addEventListener('click',()=>protectionAction('protect-stop'));
  refreshProtectionButtons();setInterval(refreshProtectionButtons,60000);
  return panel;
}
function renderManualPositionPanel(){
 const panel=mountManualPositionPanel();if(!panel)return;
 repaintNetlifyBotTradeView();
 const status=$('btManualPositionStatus'),list=$('btManualPositionRows');
 const positions=readManualPositionsForPanel(),entries=Object.entries(positions).filter(([,p])=>p&&typeof p==='object');
 list.replaceChildren();
 const fresh=Number.isFinite(latestPositionQuoteAt)&&Date.now()-latestPositionQuoteAt>=0&&Date.now()-latestPositionQuoteAt<=15000;
 status.textContent=fresh?'● Kalshi quote feed updating · last batch '+Math.max(0,Math.floor((Date.now()-latestPositionQuoteAt)/1000))+'s ago':'⚠ Kalshi quote feed stale or unavailable · no current exit valuation';
 status.style.color=fresh?'#4ade80':'#fbbf24';
 let aggregatePnl=0,valuedPositions=0;
 if(!entries.length){const empty=document.createElement('p');empty.textContent='No local browser entries. Your actual Kalshi account positions are displayed above.';empty.style.fontSize='13px';list.append(empty);}
 for(const [asset,p] of entries){
  const card=document.createElement('article');card.style.cssText='padding:11px;margin:8px 0;border:1px solid #475569;border-radius:10px;background:#0b1220';
  const side=String(p.side||'').toLowerCase(),market=latestPositionQuotes.find(row=>row.asset===asset)?.market;
  const advice=positionAdvice(p,market,latestPositionQuoteAt,engineSignals.find(sig=>sig.asset===asset));
  const bid=market&&market.ticker===p.ticker?price(market,side==='up'?'yes_bid':'no_bid'):NaN;
  const bidFresh=fresh&&market?.ticker===p.ticker&&Number.isFinite(bid)&&bid>0;
  const entry=Number(p.entry),qty=Number(p.qty)||1,fees=Number(p.fees)||0;
  const estimated=bidFresh&&Number.isFinite(entry)?(bid-entry)*qty/100-fees:NaN;
  if(Number.isFinite(estimated)){aggregatePnl+=estimated;valuedPositions++;}
  const title=document.createElement('strong');title.textContent=asset+' · '+String(p.side||'').toUpperCase()+' · '+(p.ticker||'Contract not matched');title.style.cssText='display:block;font-size:14px';
  const pnl=document.createElement('div');pnl.style.cssText='margin:9px 0;padding:10px 12px;border:2px solid '+(Number.isFinite(estimated)?(estimated>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:12px;background:'+(Number.isFinite(estimated)?(estimated>=0?'#052e16':'#450a0a'):'#172033');
  const pnlLabel=document.createElement('span');pnlLabel.textContent='LIVE P&L';pnlLabel.style.cssText='display:block;font-size:11px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
  const pnlValue=document.createElement('strong');const pnlText=Number.isFinite(estimated)?((estimated>=0?'+':'−')+'$'+Math.abs(estimated).toFixed(2)):'—';pnlValue.textContent=pnlText;pnlValue.style.cssText='display:block;font-size:clamp(28px,5vw,40px);line-height:1.05;font-weight:1000;color:'+(Number.isFinite(estimated)?(estimated>=0?'#4ade80':'#fda4af'):'#cbd5e1');
  const pnlNote=document.createElement('small');pnlNote.textContent=bidFresh?'estimated at executable Kalshi bid · fees included':'waiting for fresh matching Kalshi bid';pnlNote.style.cssText='font-size:10px;color:#cbd5e1';
  pnl.append(pnlLabel,pnlValue,pnlNote);
  const quote=document.createElement('div');quote.style.cssText='margin-top:7px;font-size:13px;line-height:1.55';
  quote.textContent='ENTRY '+(Number.isFinite(entry)?entry.toFixed(1)+'¢':'—')+' · LIVE EXIT BID '+(bidFresh?bid.toFixed(1)+'¢':'STALE / NO MATCH')+' · QTY '+qty+' · quote age '+(bidFresh?Math.floor((Date.now()-latestPositionQuoteAt)/1000)+'s':'unverified');
  const decision=document.createElement('div');decision.style.cssText='margin-top:8px;padding:8px;border-radius:8px;font-weight:900;font-size:14px;background:#1e293b';
  const exitReady=bidFresh&&advice?.exit===true;decision.textContent=!bidFresh?'WAIT · LIVE BID NOT VERIFIED':advice?.action||'HOLD';decision.style.color=exitReady?'#fb7185':!bidFresh?'#fbbf24':'#a7f3d0';
  const explanation=document.createElement('small');explanation.style.cssText='display:block;margin-top:5px;font-size:11px;line-height:1.45;opacity:.9';
  explanation.textContent=exitReady?'EXIT SIGNAL · NOT EXECUTED BY THIS BROWSER TRACKER. '+(advice.reason||''):(advice?.reason||'Waiting for a fresh matching Kalshi bid.');
  card.append(title,pnl,quote,decision,explanation);list.append(card);
 }
 const total=document.createElement('div');total.style.cssText='margin:0 0 12px;padding:13px;border:2px solid '+(valuedPositions?(aggregatePnl>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:14px;background:'+(valuedPositions?(aggregatePnl>=0?'#052e16':'#450a0a'):'#172033');
 const totalLabel=document.createElement('div');totalLabel.textContent='TOTAL OPEN POSITION P&L';totalLabel.style.cssText='font-size:12px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
 const totalValue=document.createElement('strong');totalValue.textContent=valuedPositions?(aggregatePnl>=0?'+':'−')+'$'+Math.abs(aggregatePnl).toFixed(2):'—';totalValue.style.cssText='display:block;margin:3px 0;font-size:clamp(34px,6vw,48px);line-height:1.05;font-weight:1000;color:'+(valuedPositions?(aggregatePnl>=0?'#4ade80':'#fda4af'):'#cbd5e1');
 const totalNote=document.createElement('small');totalNote.textContent=valuedPositions?valuedPositions+' browser-tracked position(s) with fresh matching bids':'No browser-tracked position with a fresh matching bid';totalNote.style.cssText='font-size:10px;color:#cbd5e1';
 total.append(totalLabel,totalValue,totalNote);list.prepend(total);
 const history=readManualExitHistory();
 if(history.length){const heading=document.createElement('strong');heading.textContent='RECENT RECORDED EXITS';heading.style.cssText='display:block;margin:12px 0 5px;font-size:12px';list.append(heading);
  for(const item of history.slice(-5).reverse()){const row=document.createElement('small');row.style.cssText='display:block;padding:5px 0;border-top:1px solid #334155;font-size:11px';
   row.textContent=item.asset+' '+String(item.side).toUpperCase()+' · '+item.ticker+' · exit '+Number(item.exitCents).toFixed(1)+'¢ · '+(Number(item.pnl)>=0?'+':'−')+'$'+Math.abs(Number(item.pnl)).toFixed(2)+' · '+new Date(item.closedAt).toLocaleTimeString()+' · USER-REPORTED, NOT EXCHANGE-VERIFIED';list.append(row);}
 }
}
window.addEventListener('banktrades:premium-contracts',renderManualPositionPanel);
window.addEventListener('storage',event=>{if(event.key==='banktrades:manual-positions:v1'||event.key===manualExitHistoryKey)renderManualPositionPanel();});
document.addEventListener('DOMContentLoaded',renderManualPositionPanel);
setInterval(()=>{if(!document.hidden)renderManualPositionPanel()},1000);
})()
+(savedCents/100).toFixed(2)+' · daily spend, loss and exposure limits still apply.';
      const fullLive=live.enabled===true,protectionOnly=d.enabled===true&&d.protectionOnly===true;
      liveTraderEnabled=fullLive;
      forceStart.disabled=false;start.disabled=false;stop.disabled=!fullLive&&!protectionOnly&&!d.busy;
      liveState.textContent=fullLive?'● LIVE · AUTO TRADING ARMED':protectionOnly?'● EXIT-ONLY PROTECTION ARMED':'● AUTO TRADING NOT ARMED';
      liveState.style.borderColor=fullLive||protectionOnly?'#22c55e':'#f59e0b';liveState.style.background=fullLive||protectionOnly?'#14532d':'#78350f';liveState.style.animation=fullLive?'bt-live-pulse 1.1s ease-in-out infinite':'none';
      forceStart.textContent=fullLive?'⚡ AUTO TRADING ARMED':'⚡ FORCE START AUTO TRADING';
      forceStart.style.opacity=fullLive?'.85':'1';
      actionStatus.textContent=fullLive
        ?'🟢 LIVE · NETLIFY AUTO TRADER ARMED · '+(live.heartbeat?.status||'WAITING FOR SIGNAL').replaceAll('_',' ')
        :live.schedulerHeartbeat?.status==='FAILED'?'NETLIFY SCHEDULER ERROR · '+String(live.schedulerHeartbeat.reason||'UNKNOWN').replaceAll('_',' ')
        :protectionOnly?'EXIT-ONLY PROTECTION IS ARMED · use yellow FORCE START AUTO TRADING to enable Pro Scalper entries.':'Yellow FORCE START AUTO TRADING arms Pro Scalper. Green START PROTECTION only protects existing positions.';
      actionStatus.style.color=fullLive||protectionOnly?'#4ade80':'#cbd5e1';
      accountList.replaceChildren();
      if(d.manualPositionsError){
        const err=document.createElement('small');err.textContent='Kalshi position read unavailable: '+d.manualPositionsError;err.style.color='#fbbf24';accountList.append(err);
      }else if(!Array.isArray(d.manualPositions)||!d.manualPositions.length){
        const empty=document.createElement('small');empty.textContent='No open Kalshi positions detected. Live auto trading can still be armed; the account will be checked again automatically.';empty.style.cssText='display:block;padding:9px;border:1px solid #334155;border-radius:9px;color:#cbd5e1';accountList.append(empty);
      }else{
        let totalCents=0,valued=0,totalQty=0;
        for(const p of d.manualPositions){
          const side=String(p.side||'').toLowerCase(),bid=Number(p.bidCents),qty=Number(p.qty)||0,pnl=Number(p.estimatedPnlCents);
          const fresh=Number.isFinite(p.quoteAt)&&Date.now()-p.quoteAt>=0&&Date.now()-p.quoteAt<=15000&&Number.isFinite(bid)&&bid>0;
          const card=document.createElement('div');card.style.cssText='margin:8px 0;padding:10px;border:1px solid #475569;border-radius:10px;background:#0b1220';
          const name=document.createElement('strong');name.textContent=p.ticker+' · '+side.toUpperCase();
          const value=document.createElement('strong');value.textContent=fresh&&Number.isFinite(pnl)?(pnl>=0?'+':'−')+'$'+(Math.abs(pnl)/100).toFixed(2):'WAITING FOR FRESH BID';value.style.cssText='display:block;font-size:22px;color:'+(pnl>=0?'#4ade80':'#fda4af');
          const detail=document.createElement('small');detail.textContent='ENTRY '+(Number.isFinite(Number(p.entryCents))?Number(p.entryCents).toFixed(1)+'¢':'—')+' · LIVE BID '+(fresh?bid.toFixed(1)+'¢':'—')+' · '+qty+' contracts';
          card.append(name,value,detail);accountList.append(card);
          if(fresh&&Number.isFinite(pnl)){totalCents+=pnl;valued++;}totalQty+=qty;
        }
        const total=document.createElement('p');total.textContent='TOTAL OPEN P&L '+(valued?(totalCents>=0?'+':'−')+'$'+(Math.abs(totalCents)/100).toFixed(2):'WAITING FOR LIVE BIDS')+' · '+totalQty+' contracts';accountList.append(total);
      }
    }catch(error){
      // A failed status read must not permanently disable START. The POST
      // endpoint performs its own owner, snapshot, risk and lock validation.
      forceStart.disabled=false;start.disabled=false;stop.disabled=true;liveState.textContent='● AUTO TRADING STATUS UNAVAILABLE';liveState.style.borderColor='#f59e0b';liveState.style.background='#78350f';
      actionStatus.textContent='STATUS UNAVAILABLE · '+error.message+' · Yellow FORCE START remains available; Netlify will validate the account before arming.';
      actionStatus.style.color='#fbbf24';
    }
  }
  async function protectionAction(action){
    const isStart=action==='protect-start',stopLive=action==='protect-stop'&&liveTraderEnabled;
    if((stop.disabled&&action==='protect-stop'&&!stopLive))return;
    if(isStart&&!window.confirm('START EXIT-ONLY PROTECTION? This manages verified existing positions; it does not open new trades.'))return;
    if(stopLive&&!window.confirm('STOP LIVE AUTO TRADING? New entries stop. Existing Kalshi positions are not automatically liquidated.'))return;
    if(!isStart&&!stopLive&&!window.confirm('STOP EXIT PROTECTION? Existing positions are not automatically liquidated.'))return;
    start.disabled=true;stop.disabled=true;
    actionStatus.textContent=isStart?'Starting exit-only position protection…':'Stopping live execution…';
    try{
      const endpoint=stopLive?'/.netlify/functions/netlify-auto-trader-control':'/.netlify/functions/kalshi-live-control';
      const serverAction=stopLive?'stop':action;
      const confirmation=isStart?'START_POSITION_PROTECTION':undefined;
      const response=await fetch(endpoint,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:serverAction,confirmation})});
      const data=await response.json();
      if(!response.ok)throw Error((data.error||'HTTP '+response.status)+(data.reason?' · '+data.reason:''));
      actionStatus.textContent=isStart?'🟢 EXIT-ONLY PROTECTION STARTED. Auto entries remain off.':'Live execution stopped. Existing positions were not liquidated.';
      actionStatus.style.color=isStart||stopLive?'#4ade80':'#fbbf24';
      await refreshProtectionButtons();
    }catch(error){actionStatus.textContent='ACTION FAILED: '+error.message;actionStatus.style.color='#fda4af';await refreshProtectionButtons();}
  }
  async function authenticateKalshi(){
    authenticate.disabled=true;
    actionStatus.textContent='CHECKING SAVED KALSHI CREDENTIALS · read-only authentication…';
    actionStatus.style.color='#bfdbfe';
    try{
      const statusResponse=await fetch('/.netlify/functions/kalshi-credentials',{credentials:'same-origin',cache:'no-store'});
      const status=await statusResponse.json();
      if(!statusResponse.ok)throw Error(status.error||'CREDENTIAL_STATUS_HTTP_'+statusResponse.status);
      if(!status.credentialsStored){
        throw Error(status.reason||'NO_ENCRYPTED_KALSHI_CREDENTIALS_SAVED · connect a newly generated Kalshi API key first.');
      }
      if(status.connected===true){
        actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
        actionStatus.style.color='#4ade80';
        return;
      }
      const response=await fetch('/.netlify/functions/kalshi-credentials',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'authenticate'})});
      const data=await response.json();
      if(!response.ok)throw Error(data.error||'KALSHI_AUTHENTICATION_FAILED');
      actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
      actionStatus.style.color='#4ade80';
    }catch(error){
      actionStatus.textContent='KALSHI AUTHENTICATION FAILED · '+error.message;
      actionStatus.style.color='#fda4af';
    }finally{authenticate.disabled=false;}
  }
  async function forceStartAutoTrading(){
    if(liveTraderEnabled){actionStatus.textContent='LIVE AUTO TRADING IS ALREADY ARMED · waiting for Pro Scalper signals.';actionStatus.style.color='#4ade80';return;}
    if(!window.confirm('FORCE START LIVE AUTO TRADING? It follows qualified Pro Scalper signals until STOP PROTECTION. Limits remain $1/order, $5 daily spend, $3 daily loss, one open position, $5 maximum exposure.'))return;
    forceStart.disabled=true;start.disabled=true;stop.disabled=true;
    actionStatus.textContent='VERIFYING KALSHI ACCOUNT · checking positions, risk limits and execution lock…';
    const postControl=async(action,extra={})=>{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
      const data=await response.json();
      if(!response.ok){const error=new Error(data.error||'HTTP '+response.status);error.code=data.error||'HTTP_'+response.status;error.detail=data.reason||null;throw error;}
      return data;
    };
    try{
      let data;
      try{
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }catch(firstError){
        const recoverable=['STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED','SETTLEMENT_MISMATCH','SETTLEMENT_REVENUE_MISMATCH'].includes(firstError.code);
        if(!recoverable)throw firstError;
        actionStatus.textContent='SAFE RECOVERY · checking Kalshi positions and resting orders before clearing stale bot history…';
        const flat=await postControl('force-flat-check');
        if(flat.verifiedFlat!==true)throw firstError;
        actionStatus.textContent='ACCOUNT VERIFIED FLAT · retrying FORCE START…';
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }
      actionStatus.textContent='🟢 LIVE AUTO TRADING ARMED · '+(data.status||'ARMED_WAITING')+' · stays on until STOP PROTECTION.';
      actionStatus.style.color='#4ade80';
    }catch(error){actionStatus.textContent='FORCE START FAILED · '+error.code+(error.detail?' · '+error.detail:'')+(error.message!==error.code?' · '+error.message:'');actionStatus.style.color='#fda4af';}
    await refreshProtectionButtons();
  }
  authenticate.addEventListener('click',authenticateKalshi);
  forceStart.addEventListener('click',forceStartAutoTrading);
  start.addEventListener('click',()=>protectionAction('protect-start'));
  stop.addEventListener('click',()=>protectionAction('protect-stop'));
  refreshProtectionButtons();setInterval(refreshProtectionButtons,60000);
  return panel;
}
function renderManualPositionPanel(){
 const panel=mountManualPositionPanel();if(!panel)return;
 repaintNetlifyBotTradeView();
 const status=$('btManualPositionStatus'),list=$('btManualPositionRows');
 const positions=readManualPositionsForPanel(),entries=Object.entries(positions).filter(([,p])=>p&&typeof p==='object');
 list.replaceChildren();
 const fresh=Number.isFinite(latestPositionQuoteAt)&&Date.now()-latestPositionQuoteAt>=0&&Date.now()-latestPositionQuoteAt<=15000;
 status.textContent=fresh?'● Kalshi quote feed updating · last batch '+Math.max(0,Math.floor((Date.now()-latestPositionQuoteAt)/1000))+'s ago':'⚠ Kalshi quote feed stale or unavailable · no current exit valuation';
 status.style.color=fresh?'#4ade80':'#fbbf24';
 let aggregatePnl=0,valuedPositions=0;
 if(!entries.length){const empty=document.createElement('p');empty.textContent='No local browser entries. Your actual Kalshi account positions are displayed above.';empty.style.fontSize='13px';list.append(empty);}
 for(const [asset,p] of entries){
  const card=document.createElement('article');card.style.cssText='padding:11px;margin:8px 0;border:1px solid #475569;border-radius:10px;background:#0b1220';
  const side=String(p.side||'').toLowerCase(),market=latestPositionQuotes.find(row=>row.asset===asset)?.market;
  const advice=positionAdvice(p,market,latestPositionQuoteAt,engineSignals.find(sig=>sig.asset===asset));
  const bid=market&&market.ticker===p.ticker?price(market,side==='up'?'yes_bid':'no_bid'):NaN;
  const bidFresh=fresh&&market?.ticker===p.ticker&&Number.isFinite(bid)&&bid>0;
  const entry=Number(p.entry),qty=Number(p.qty)||1,fees=Number(p.fees)||0;
  const estimated=bidFresh&&Number.isFinite(entry)?(bid-entry)*qty/100-fees:NaN;
  if(Number.isFinite(estimated)){aggregatePnl+=estimated;valuedPositions++;}
  const title=document.createElement('strong');title.textContent=asset+' · '+String(p.side||'').toUpperCase()+' · '+(p.ticker||'Contract not matched');title.style.cssText='display:block;font-size:14px';
  const pnl=document.createElement('div');pnl.style.cssText='margin:9px 0;padding:10px 12px;border:2px solid '+(Number.isFinite(estimated)?(estimated>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:12px;background:'+(Number.isFinite(estimated)?(estimated>=0?'#052e16':'#450a0a'):'#172033');
  const pnlLabel=document.createElement('span');pnlLabel.textContent='LIVE P&L';pnlLabel.style.cssText='display:block;font-size:11px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
  const pnlValue=document.createElement('strong');const pnlText=Number.isFinite(estimated)?((estimated>=0?'+':'−')+'$'+Math.abs(estimated).toFixed(2)):'—';pnlValue.textContent=pnlText;pnlValue.style.cssText='display:block;font-size:clamp(28px,5vw,40px);line-height:1.05;font-weight:1000;color:'+(Number.isFinite(estimated)?(estimated>=0?'#4ade80':'#fda4af'):'#cbd5e1');
  const pnlNote=document.createElement('small');pnlNote.textContent=bidFresh?'estimated at executable Kalshi bid · fees included':'waiting for fresh matching Kalshi bid';pnlNote.style.cssText='font-size:10px;color:#cbd5e1';
  pnl.append(pnlLabel,pnlValue,pnlNote);
  const quote=document.createElement('div');quote.style.cssText='margin-top:7px;font-size:13px;line-height:1.55';
  quote.textContent='ENTRY '+(Number.isFinite(entry)?entry.toFixed(1)+'¢':'—')+' · LIVE EXIT BID '+(bidFresh?bid.toFixed(1)+'¢':'STALE / NO MATCH')+' · QTY '+qty+' · quote age '+(bidFresh?Math.floor((Date.now()-latestPositionQuoteAt)/1000)+'s':'unverified');
  const decision=document.createElement('div');decision.style.cssText='margin-top:8px;padding:8px;border-radius:8px;font-weight:900;font-size:14px;background:#1e293b';
  const exitReady=bidFresh&&advice?.exit===true;decision.textContent=!bidFresh?'WAIT · LIVE BID NOT VERIFIED':advice?.action||'HOLD';decision.style.color=exitReady?'#fb7185':!bidFresh?'#fbbf24':'#a7f3d0';
  const explanation=document.createElement('small');explanation.style.cssText='display:block;margin-top:5px;font-size:11px;line-height:1.45;opacity:.9';
  explanation.textContent=exitReady?'EXIT SIGNAL · NOT EXECUTED BY THIS BROWSER TRACKER. '+(advice.reason||''):(advice?.reason||'Waiting for a fresh matching Kalshi bid.');
  card.append(title,pnl,quote,decision,explanation);list.append(card);
 }
 const total=document.createElement('div');total.style.cssText='margin:0 0 12px;padding:13px;border:2px solid '+(valuedPositions?(aggregatePnl>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:14px;background:'+(valuedPositions?(aggregatePnl>=0?'#052e16':'#450a0a'):'#172033');
 const totalLabel=document.createElement('div');totalLabel.textContent='TOTAL OPEN POSITION P&L';totalLabel.style.cssText='font-size:12px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
 const totalValue=document.createElement('strong');totalValue.textContent=valuedPositions?(aggregatePnl>=0?'+':'−')+'$'+Math.abs(aggregatePnl).toFixed(2):'—';totalValue.style.cssText='display:block;margin:3px 0;font-size:clamp(34px,6vw,48px);line-height:1.05;font-weight:1000;color:'+(valuedPositions?(aggregatePnl>=0?'#4ade80':'#fda4af'):'#cbd5e1');
 const totalNote=document.createElement('small');totalNote.textContent=valuedPositions?valuedPositions+' browser-tracked position(s) with fresh matching bids':'No browser-tracked position with a fresh matching bid';totalNote.style.cssText='font-size:10px;color:#cbd5e1';
 total.append(totalLabel,totalValue,totalNote);list.prepend(total);
 const history=readManualExitHistory();
 if(history.length){const heading=document.createElement('strong');heading.textContent='RECENT RECORDED EXITS';heading.style.cssText='display:block;margin:12px 0 5px;font-size:12px';list.append(heading);
  for(const item of history.slice(-5).reverse()){const row=document.createElement('small');row.style.cssText='display:block;padding:5px 0;border-top:1px solid #334155;font-size:11px';
   row.textContent=item.asset+' '+String(item.side).toUpperCase()+' · '+item.ticker+' · exit '+Number(item.exitCents).toFixed(1)+'¢ · '+(Number(item.pnl)>=0?'+':'−')+'$'+Math.abs(Number(item.pnl)).toFixed(2)+' · '+new Date(item.closedAt).toLocaleTimeString()+' · USER-REPORTED, NOT EXCHANGE-VERIFIED';list.append(row);}
 }
}
window.addEventListener('banktrades:premium-contracts',renderManualPositionPanel);
window.addEventListener('storage',event=>{if(event.key==='banktrades:manual-positions:v1'||event.key===manualExitHistoryKey)renderManualPositionPanel();});
document.addEventListener('DOMContentLoaded',renderManualPositionPanel);
setInterval(()=>{if(!document.hidden)renderManualPositionPanel()},1000);
})()
+amount.toFixed(2)+'. Daily spend, loss, exposure and exchange checks remain active.'))return;
    forceStart.disabled=true;start.disabled=true;stop.disabled=true;
    actionStatus.textContent='VERIFYING KALSHI ACCOUNT · checking positions, risk limits and execution lock…';
    const postControl=async(action,extra={})=>{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
      const data=await response.json();
      if(!response.ok){const error=new Error(data.error||'HTTP '+response.status);error.code=data.error||'HTTP_'+response.status;error.detail=data.reason||null;throw error;}
      return data;
    };
    try{
      let data;
      try{
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }catch(firstError){
        const recoverable=['STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED','SETTLEMENT_MISMATCH','SETTLEMENT_REVENUE_MISMATCH'].includes(firstError.code);
        if(!recoverable)throw firstError;
        actionStatus.textContent='SAFE RECOVERY · checking Kalshi positions and resting orders before clearing stale bot history…';
        const flat=await postControl('force-flat-check');
        if(flat.verifiedFlat!==true)throw firstError;
        actionStatus.textContent='ACCOUNT VERIFIED FLAT · retrying FORCE START…';
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }
      actionStatus.textContent='🟢 LIVE AUTO TRADING ARMED · '+(data.status||'ARMED_WAITING')+' · stays on until STOP PROTECTION.';
      actionStatus.style.color='#4ade80';
    }catch(error){actionStatus.textContent='FORCE START FAILED · '+error.code+(error.detail?' · '+error.detail:'')+(error.message!==error.code?' · '+error.message:'');actionStatus.style.color='#fda4af';}
    await refreshProtectionButtons();
  }
  authenticate.addEventListener('click',authenticateKalshi);
  forceStart.addEventListener('click',forceStartAutoTrading);
  start.addEventListener('click',()=>protectionAction('protect-start'));
  stop.addEventListener('click',()=>protectionAction('protect-stop'));
  refreshProtectionButtons();setInterval(refreshProtectionButtons,60000);
  return panel;
}
function renderManualPositionPanel(){
 const panel=mountManualPositionPanel();if(!panel)return;
 repaintNetlifyBotTradeView();
 const status=$('btManualPositionStatus'),list=$('btManualPositionRows');
 const positions=readManualPositionsForPanel(),entries=Object.entries(positions).filter(([,p])=>p&&typeof p==='object');
 list.replaceChildren();
 const fresh=Number.isFinite(latestPositionQuoteAt)&&Date.now()-latestPositionQuoteAt>=0&&Date.now()-latestPositionQuoteAt<=15000;
 status.textContent=fresh?'● Kalshi quote feed updating · last batch '+Math.max(0,Math.floor((Date.now()-latestPositionQuoteAt)/1000))+'s ago':'⚠ Kalshi quote feed stale or unavailable · no current exit valuation';
 status.style.color=fresh?'#4ade80':'#fbbf24';
 let aggregatePnl=0,valuedPositions=0;
 if(!entries.length){const empty=document.createElement('p');empty.textContent='No local browser entries. Your actual Kalshi account positions are displayed above.';empty.style.fontSize='13px';list.append(empty);}
 for(const [asset,p] of entries){
  const card=document.createElement('article');card.style.cssText='padding:11px;margin:8px 0;border:1px solid #475569;border-radius:10px;background:#0b1220';
  const side=String(p.side||'').toLowerCase(),market=latestPositionQuotes.find(row=>row.asset===asset)?.market;
  const advice=positionAdvice(p,market,latestPositionQuoteAt,engineSignals.find(sig=>sig.asset===asset));
  const bid=market&&market.ticker===p.ticker?price(market,side==='up'?'yes_bid':'no_bid'):NaN;
  const bidFresh=fresh&&market?.ticker===p.ticker&&Number.isFinite(bid)&&bid>0;
  const entry=Number(p.entry),qty=Number(p.qty)||1,fees=Number(p.fees)||0;
  const estimated=bidFresh&&Number.isFinite(entry)?(bid-entry)*qty/100-fees:NaN;
  if(Number.isFinite(estimated)){aggregatePnl+=estimated;valuedPositions++;}
  const title=document.createElement('strong');title.textContent=asset+' · '+String(p.side||'').toUpperCase()+' · '+(p.ticker||'Contract not matched');title.style.cssText='display:block;font-size:14px';
  const pnl=document.createElement('div');pnl.style.cssText='margin:9px 0;padding:10px 12px;border:2px solid '+(Number.isFinite(estimated)?(estimated>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:12px;background:'+(Number.isFinite(estimated)?(estimated>=0?'#052e16':'#450a0a'):'#172033');
  const pnlLabel=document.createElement('span');pnlLabel.textContent='LIVE P&L';pnlLabel.style.cssText='display:block;font-size:11px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
  const pnlValue=document.createElement('strong');const pnlText=Number.isFinite(estimated)?((estimated>=0?'+':'−')+'$'+Math.abs(estimated).toFixed(2)):'—';pnlValue.textContent=pnlText;pnlValue.style.cssText='display:block;font-size:clamp(28px,5vw,40px);line-height:1.05;font-weight:1000;color:'+(Number.isFinite(estimated)?(estimated>=0?'#4ade80':'#fda4af'):'#cbd5e1');
  const pnlNote=document.createElement('small');pnlNote.textContent=bidFresh?'estimated at executable Kalshi bid · fees included':'waiting for fresh matching Kalshi bid';pnlNote.style.cssText='font-size:10px;color:#cbd5e1';
  pnl.append(pnlLabel,pnlValue,pnlNote);
  const quote=document.createElement('div');quote.style.cssText='margin-top:7px;font-size:13px;line-height:1.55';
  quote.textContent='ENTRY '+(Number.isFinite(entry)?entry.toFixed(1)+'¢':'—')+' · LIVE EXIT BID '+(bidFresh?bid.toFixed(1)+'¢':'STALE / NO MATCH')+' · QTY '+qty+' · quote age '+(bidFresh?Math.floor((Date.now()-latestPositionQuoteAt)/1000)+'s':'unverified');
  const decision=document.createElement('div');decision.style.cssText='margin-top:8px;padding:8px;border-radius:8px;font-weight:900;font-size:14px;background:#1e293b';
  const exitReady=bidFresh&&advice?.exit===true;decision.textContent=!bidFresh?'WAIT · LIVE BID NOT VERIFIED':advice?.action||'HOLD';decision.style.color=exitReady?'#fb7185':!bidFresh?'#fbbf24':'#a7f3d0';
  const explanation=document.createElement('small');explanation.style.cssText='display:block;margin-top:5px;font-size:11px;line-height:1.45;opacity:.9';
  explanation.textContent=exitReady?'EXIT SIGNAL · NOT EXECUTED BY THIS BROWSER TRACKER. '+(advice.reason||''):(advice?.reason||'Waiting for a fresh matching Kalshi bid.');
  card.append(title,pnl,quote,decision,explanation);list.append(card);
 }
 const total=document.createElement('div');total.style.cssText='margin:0 0 12px;padding:13px;border:2px solid '+(valuedPositions?(aggregatePnl>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:14px;background:'+(valuedPositions?(aggregatePnl>=0?'#052e16':'#450a0a'):'#172033');
 const totalLabel=document.createElement('div');totalLabel.textContent='TOTAL OPEN POSITION P&L';totalLabel.style.cssText='font-size:12px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
 const totalValue=document.createElement('strong');totalValue.textContent=valuedPositions?(aggregatePnl>=0?'+':'−')+'$'+Math.abs(aggregatePnl).toFixed(2):'—';totalValue.style.cssText='display:block;margin:3px 0;font-size:clamp(34px,6vw,48px);line-height:1.05;font-weight:1000;color:'+(valuedPositions?(aggregatePnl>=0?'#4ade80':'#fda4af'):'#cbd5e1');
 const totalNote=document.createElement('small');totalNote.textContent=valuedPositions?valuedPositions+' browser-tracked position(s) with fresh matching bids':'No browser-tracked position with a fresh matching bid';totalNote.style.cssText='font-size:10px;color:#cbd5e1';
 total.append(totalLabel,totalValue,totalNote);list.prepend(total);
 const history=readManualExitHistory();
 if(history.length){const heading=document.createElement('strong');heading.textContent='RECENT RECORDED EXITS';heading.style.cssText='display:block;margin:12px 0 5px;font-size:12px';list.append(heading);
  for(const item of history.slice(-5).reverse()){const row=document.createElement('small');row.style.cssText='display:block;padding:5px 0;border-top:1px solid #334155;font-size:11px';
   row.textContent=item.asset+' '+String(item.side).toUpperCase()+' · '+item.ticker+' · exit '+Number(item.exitCents).toFixed(1)+'¢ · '+(Number(item.pnl)>=0?'+':'−')+'$'+Math.abs(Number(item.pnl)).toFixed(2)+' · '+new Date(item.closedAt).toLocaleTimeString()+' · USER-REPORTED, NOT EXCHANGE-VERIFIED';list.append(row);}
 }
}
window.addEventListener('banktrades:premium-contracts',renderManualPositionPanel);
window.addEventListener('storage',event=>{if(event.key==='banktrades:manual-positions:v1'||event.key===manualExitHistoryKey)renderManualPositionPanel();});
document.addEventListener('DOMContentLoaded',renderManualPositionPanel);
setInterval(()=>{if(!document.hidden)renderManualPositionPanel()},1000);
})()
+(savedCents/100).toFixed(2)+' · daily spend, loss and exposure limits still apply.';
      const fullLive=live.enabled===true,protectionOnly=d.enabled===true&&d.protectionOnly===true;
      liveTraderEnabled=fullLive;
      forceStart.disabled=false;start.disabled=false;stop.disabled=!fullLive&&!protectionOnly&&!d.busy;
      liveState.textContent=fullLive?'● LIVE · AUTO TRADING ARMED':protectionOnly?'● EXIT-ONLY PROTECTION ARMED':'● AUTO TRADING NOT ARMED';
      liveState.style.borderColor=fullLive||protectionOnly?'#22c55e':'#f59e0b';liveState.style.background=fullLive||protectionOnly?'#14532d':'#78350f';liveState.style.animation=fullLive?'bt-live-pulse 1.1s ease-in-out infinite':'none';
      forceStart.textContent=fullLive?'⚡ AUTO TRADING ARMED':'⚡ FORCE START AUTO TRADING';
      forceStart.style.opacity=fullLive?'.85':'1';
      actionStatus.textContent=fullLive
        ?'🟢 LIVE · NETLIFY AUTO TRADER ARMED · '+(live.heartbeat?.status||'WAITING FOR SIGNAL').replaceAll('_',' ')
        :live.schedulerHeartbeat?.status==='FAILED'?'NETLIFY SCHEDULER ERROR · '+String(live.schedulerHeartbeat.reason||'UNKNOWN').replaceAll('_',' ')
        :protectionOnly?'EXIT-ONLY PROTECTION IS ARMED · use yellow FORCE START AUTO TRADING to enable Pro Scalper entries.':'Yellow FORCE START AUTO TRADING arms Pro Scalper. Green START PROTECTION only protects existing positions.';
      actionStatus.style.color=fullLive||protectionOnly?'#4ade80':'#cbd5e1';
      accountList.replaceChildren();
      if(d.manualPositionsError){
        const err=document.createElement('small');err.textContent='Kalshi position read unavailable: '+d.manualPositionsError;err.style.color='#fbbf24';accountList.append(err);
      }else if(!Array.isArray(d.manualPositions)||!d.manualPositions.length){
        const empty=document.createElement('small');empty.textContent='No open Kalshi positions detected. Live auto trading can still be armed; the account will be checked again automatically.';empty.style.cssText='display:block;padding:9px;border:1px solid #334155;border-radius:9px;color:#cbd5e1';accountList.append(empty);
      }else{
        let totalCents=0,valued=0,totalQty=0;
        for(const p of d.manualPositions){
          const side=String(p.side||'').toLowerCase(),bid=Number(p.bidCents),qty=Number(p.qty)||0,pnl=Number(p.estimatedPnlCents);
          const fresh=Number.isFinite(p.quoteAt)&&Date.now()-p.quoteAt>=0&&Date.now()-p.quoteAt<=15000&&Number.isFinite(bid)&&bid>0;
          const card=document.createElement('div');card.style.cssText='margin:8px 0;padding:10px;border:1px solid #475569;border-radius:10px;background:#0b1220';
          const name=document.createElement('strong');name.textContent=p.ticker+' · '+side.toUpperCase();
          const value=document.createElement('strong');value.textContent=fresh&&Number.isFinite(pnl)?(pnl>=0?'+':'−')+'$'+(Math.abs(pnl)/100).toFixed(2):'WAITING FOR FRESH BID';value.style.cssText='display:block;font-size:22px;color:'+(pnl>=0?'#4ade80':'#fda4af');
          const detail=document.createElement('small');detail.textContent='ENTRY '+(Number.isFinite(Number(p.entryCents))?Number(p.entryCents).toFixed(1)+'¢':'—')+' · LIVE BID '+(fresh?bid.toFixed(1)+'¢':'—')+' · '+qty+' contracts';
          card.append(name,value,detail);accountList.append(card);
          if(fresh&&Number.isFinite(pnl)){totalCents+=pnl;valued++;}totalQty+=qty;
        }
        const total=document.createElement('p');total.textContent='TOTAL OPEN P&L '+(valued?(totalCents>=0?'+':'−')+'$'+(Math.abs(totalCents)/100).toFixed(2):'WAITING FOR LIVE BIDS')+' · '+totalQty+' contracts';accountList.append(total);
      }
    }catch(error){
      // A failed status read must not permanently disable START. The POST
      // endpoint performs its own owner, snapshot, risk and lock validation.
      forceStart.disabled=false;start.disabled=false;stop.disabled=true;liveState.textContent='● AUTO TRADING STATUS UNAVAILABLE';liveState.style.borderColor='#f59e0b';liveState.style.background='#78350f';
      actionStatus.textContent='STATUS UNAVAILABLE · '+error.message+' · Yellow FORCE START remains available; Netlify will validate the account before arming.';
      actionStatus.style.color='#fbbf24';
    }
  }
  async function protectionAction(action){
    const isStart=action==='protect-start',stopLive=action==='protect-stop'&&liveTraderEnabled;
    if((stop.disabled&&action==='protect-stop'&&!stopLive))return;
    if(isStart&&!window.confirm('START EXIT-ONLY PROTECTION? This manages verified existing positions; it does not open new trades.'))return;
    if(stopLive&&!window.confirm('STOP LIVE AUTO TRADING? New entries stop. Existing Kalshi positions are not automatically liquidated.'))return;
    if(!isStart&&!stopLive&&!window.confirm('STOP EXIT PROTECTION? Existing positions are not automatically liquidated.'))return;
    start.disabled=true;stop.disabled=true;
    actionStatus.textContent=isStart?'Starting exit-only position protection…':'Stopping live execution…';
    try{
      const endpoint=stopLive?'/.netlify/functions/netlify-auto-trader-control':'/.netlify/functions/kalshi-live-control';
      const serverAction=stopLive?'stop':action;
      const confirmation=isStart?'START_POSITION_PROTECTION':undefined;
      const response=await fetch(endpoint,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:serverAction,confirmation})});
      const data=await response.json();
      if(!response.ok)throw Error((data.error||'HTTP '+response.status)+(data.reason?' · '+data.reason:''));
      actionStatus.textContent=isStart?'🟢 EXIT-ONLY PROTECTION STARTED. Auto entries remain off.':'Live execution stopped. Existing positions were not liquidated.';
      actionStatus.style.color=isStart||stopLive?'#4ade80':'#fbbf24';
      await refreshProtectionButtons();
    }catch(error){actionStatus.textContent='ACTION FAILED: '+error.message;actionStatus.style.color='#fda4af';await refreshProtectionButtons();}
  }
  async function authenticateKalshi(){
    authenticate.disabled=true;
    actionStatus.textContent='CHECKING SAVED KALSHI CREDENTIALS · read-only authentication…';
    actionStatus.style.color='#bfdbfe';
    try{
      const statusResponse=await fetch('/.netlify/functions/kalshi-credentials',{credentials:'same-origin',cache:'no-store'});
      const status=await statusResponse.json();
      if(!statusResponse.ok)throw Error(status.error||'CREDENTIAL_STATUS_HTTP_'+statusResponse.status);
      if(!status.credentialsStored){
        throw Error(status.reason||'NO_ENCRYPTED_KALSHI_CREDENTIALS_SAVED · connect a newly generated Kalshi API key first.');
      }
      if(status.connected===true){
        actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
        actionStatus.style.color='#4ade80';
        return;
      }
      const response=await fetch('/.netlify/functions/kalshi-credentials',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'authenticate'})});
      const data=await response.json();
      if(!response.ok)throw Error(data.error||'KALSHI_AUTHENTICATION_FAILED');
      actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
      actionStatus.style.color='#4ade80';
    }catch(error){
      actionStatus.textContent='KALSHI AUTHENTICATION FAILED · '+error.message;
      actionStatus.style.color='#fda4af';
    }finally{authenticate.disabled=false;}
  }
  async function forceStartAutoTrading(){
    if(liveTraderEnabled){actionStatus.textContent='LIVE AUTO TRADING IS ALREADY ARMED · waiting for Pro Scalper signals.';actionStatus.style.color='#4ade80';return;}
    if(!window.confirm('FORCE START LIVE AUTO TRADING? It follows qualified Pro Scalper signals until STOP PROTECTION. Limits remain $1/order, $5 daily spend, $3 daily loss, one open position, $5 maximum exposure.'))return;
    forceStart.disabled=true;start.disabled=true;stop.disabled=true;
    actionStatus.textContent='VERIFYING KALSHI ACCOUNT · checking positions, risk limits and execution lock…';
    const postControl=async(action,extra={})=>{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
      const data=await response.json();
      if(!response.ok){const error=new Error(data.error||'HTTP '+response.status);error.code=data.error||'HTTP_'+response.status;error.detail=data.reason||null;throw error;}
      return data;
    };
    try{
      let data;
      try{
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }catch(firstError){
        const recoverable=['STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED','SETTLEMENT_MISMATCH','SETTLEMENT_REVENUE_MISMATCH'].includes(firstError.code);
        if(!recoverable)throw firstError;
        actionStatus.textContent='SAFE RECOVERY · checking Kalshi positions and resting orders before clearing stale bot history…';
        const flat=await postControl('force-flat-check');
        if(flat.verifiedFlat!==true)throw firstError;
        actionStatus.textContent='ACCOUNT VERIFIED FLAT · retrying FORCE START…';
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }
      actionStatus.textContent='🟢 LIVE AUTO TRADING ARMED · '+(data.status||'ARMED_WAITING')+' · stays on until STOP PROTECTION.';
      actionStatus.style.color='#4ade80';
    }catch(error){actionStatus.textContent='FORCE START FAILED · '+error.code+(error.detail?' · '+error.detail:'')+(error.message!==error.code?' · '+error.message:'');actionStatus.style.color='#fda4af';}
    await refreshProtectionButtons();
  }
  authenticate.addEventListener('click',authenticateKalshi);
  forceStart.addEventListener('click',forceStartAutoTrading);
  start.addEventListener('click',()=>protectionAction('protect-start'));
  stop.addEventListener('click',()=>protectionAction('protect-stop'));
  refreshProtectionButtons();setInterval(refreshProtectionButtons,60000);
  return panel;
}
function renderManualPositionPanel(){
 const panel=mountManualPositionPanel();if(!panel)return;
 repaintNetlifyBotTradeView();
 const status=$('btManualPositionStatus'),list=$('btManualPositionRows');
 const positions=readManualPositionsForPanel(),entries=Object.entries(positions).filter(([,p])=>p&&typeof p==='object');
 list.replaceChildren();
 const fresh=Number.isFinite(latestPositionQuoteAt)&&Date.now()-latestPositionQuoteAt>=0&&Date.now()-latestPositionQuoteAt<=15000;
 status.textContent=fresh?'● Kalshi quote feed updating · last batch '+Math.max(0,Math.floor((Date.now()-latestPositionQuoteAt)/1000))+'s ago':'⚠ Kalshi quote feed stale or unavailable · no current exit valuation';
 status.style.color=fresh?'#4ade80':'#fbbf24';
 let aggregatePnl=0,valuedPositions=0;
 if(!entries.length){const empty=document.createElement('p');empty.textContent='No local browser entries. Your actual Kalshi account positions are displayed above.';empty.style.fontSize='13px';list.append(empty);}
 for(const [asset,p] of entries){
  const card=document.createElement('article');card.style.cssText='padding:11px;margin:8px 0;border:1px solid #475569;border-radius:10px;background:#0b1220';
  const side=String(p.side||'').toLowerCase(),market=latestPositionQuotes.find(row=>row.asset===asset)?.market;
  const advice=positionAdvice(p,market,latestPositionQuoteAt,engineSignals.find(sig=>sig.asset===asset));
  const bid=market&&market.ticker===p.ticker?price(market,side==='up'?'yes_bid':'no_bid'):NaN;
  const bidFresh=fresh&&market?.ticker===p.ticker&&Number.isFinite(bid)&&bid>0;
  const entry=Number(p.entry),qty=Number(p.qty)||1,fees=Number(p.fees)||0;
  const estimated=bidFresh&&Number.isFinite(entry)?(bid-entry)*qty/100-fees:NaN;
  if(Number.isFinite(estimated)){aggregatePnl+=estimated;valuedPositions++;}
  const title=document.createElement('strong');title.textContent=asset+' · '+String(p.side||'').toUpperCase()+' · '+(p.ticker||'Contract not matched');title.style.cssText='display:block;font-size:14px';
  const pnl=document.createElement('div');pnl.style.cssText='margin:9px 0;padding:10px 12px;border:2px solid '+(Number.isFinite(estimated)?(estimated>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:12px;background:'+(Number.isFinite(estimated)?(estimated>=0?'#052e16':'#450a0a'):'#172033');
  const pnlLabel=document.createElement('span');pnlLabel.textContent='LIVE P&L';pnlLabel.style.cssText='display:block;font-size:11px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
  const pnlValue=document.createElement('strong');const pnlText=Number.isFinite(estimated)?((estimated>=0?'+':'−')+'$'+Math.abs(estimated).toFixed(2)):'—';pnlValue.textContent=pnlText;pnlValue.style.cssText='display:block;font-size:clamp(28px,5vw,40px);line-height:1.05;font-weight:1000;color:'+(Number.isFinite(estimated)?(estimated>=0?'#4ade80':'#fda4af'):'#cbd5e1');
  const pnlNote=document.createElement('small');pnlNote.textContent=bidFresh?'estimated at executable Kalshi bid · fees included':'waiting for fresh matching Kalshi bid';pnlNote.style.cssText='font-size:10px;color:#cbd5e1';
  pnl.append(pnlLabel,pnlValue,pnlNote);
  const quote=document.createElement('div');quote.style.cssText='margin-top:7px;font-size:13px;line-height:1.55';
  quote.textContent='ENTRY '+(Number.isFinite(entry)?entry.toFixed(1)+'¢':'—')+' · LIVE EXIT BID '+(bidFresh?bid.toFixed(1)+'¢':'STALE / NO MATCH')+' · QTY '+qty+' · quote age '+(bidFresh?Math.floor((Date.now()-latestPositionQuoteAt)/1000)+'s':'unverified');
  const decision=document.createElement('div');decision.style.cssText='margin-top:8px;padding:8px;border-radius:8px;font-weight:900;font-size:14px;background:#1e293b';
  const exitReady=bidFresh&&advice?.exit===true;decision.textContent=!bidFresh?'WAIT · LIVE BID NOT VERIFIED':advice?.action||'HOLD';decision.style.color=exitReady?'#fb7185':!bidFresh?'#fbbf24':'#a7f3d0';
  const explanation=document.createElement('small');explanation.style.cssText='display:block;margin-top:5px;font-size:11px;line-height:1.45;opacity:.9';
  explanation.textContent=exitReady?'EXIT SIGNAL · NOT EXECUTED BY THIS BROWSER TRACKER. '+(advice.reason||''):(advice?.reason||'Waiting for a fresh matching Kalshi bid.');
  card.append(title,pnl,quote,decision,explanation);list.append(card);
 }
 const total=document.createElement('div');total.style.cssText='margin:0 0 12px;padding:13px;border:2px solid '+(valuedPositions?(aggregatePnl>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:14px;background:'+(valuedPositions?(aggregatePnl>=0?'#052e16':'#450a0a'):'#172033');
 const totalLabel=document.createElement('div');totalLabel.textContent='TOTAL OPEN POSITION P&L';totalLabel.style.cssText='font-size:12px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
 const totalValue=document.createElement('strong');totalValue.textContent=valuedPositions?(aggregatePnl>=0?'+':'−')+'$'+Math.abs(aggregatePnl).toFixed(2):'—';totalValue.style.cssText='display:block;margin:3px 0;font-size:clamp(34px,6vw,48px);line-height:1.05;font-weight:1000;color:'+(valuedPositions?(aggregatePnl>=0?'#4ade80':'#fda4af'):'#cbd5e1');
 const totalNote=document.createElement('small');totalNote.textContent=valuedPositions?valuedPositions+' browser-tracked position(s) with fresh matching bids':'No browser-tracked position with a fresh matching bid';totalNote.style.cssText='font-size:10px;color:#cbd5e1';
 total.append(totalLabel,totalValue,totalNote);list.prepend(total);
 const history=readManualExitHistory();
 if(history.length){const heading=document.createElement('strong');heading.textContent='RECENT RECORDED EXITS';heading.style.cssText='display:block;margin:12px 0 5px;font-size:12px';list.append(heading);
  for(const item of history.slice(-5).reverse()){const row=document.createElement('small');row.style.cssText='display:block;padding:5px 0;border-top:1px solid #334155;font-size:11px';
   row.textContent=item.asset+' '+String(item.side).toUpperCase()+' · '+item.ticker+' · exit '+Number(item.exitCents).toFixed(1)+'¢ · '+(Number(item.pnl)>=0?'+':'−')+'$'+Math.abs(Number(item.pnl)).toFixed(2)+' · '+new Date(item.closedAt).toLocaleTimeString()+' · USER-REPORTED, NOT EXCHANGE-VERIFIED';list.append(row);}
 }
}
window.addEventListener('banktrades:premium-contracts',renderManualPositionPanel);
window.addEventListener('storage',event=>{if(event.key==='banktrades:manual-positions:v1'||event.key===manualExitHistoryKey)renderManualPositionPanel();});
document.addEventListener('DOMContentLoaded',renderManualPositionPanel);
setInterval(()=>{if(!document.hidden)renderManualPositionPanel()},1000);
})()
+(savedCents/100).toFixed(2)+' · daily spend, loss and exposure limits still apply.';
      const fullLive=live.enabled===true,protectionOnly=d.enabled===true&&d.protectionOnly===true;
      liveTraderEnabled=fullLive;
      forceStart.disabled=false;start.disabled=false;stop.disabled=!fullLive&&!protectionOnly&&!d.busy;
      liveState.textContent=fullLive?'● LIVE · AUTO TRADING ARMED':protectionOnly?'● EXIT-ONLY PROTECTION ARMED':'● AUTO TRADING NOT ARMED';
      liveState.style.borderColor=fullLive||protectionOnly?'#22c55e':'#f59e0b';liveState.style.background=fullLive||protectionOnly?'#14532d':'#78350f';liveState.style.animation=fullLive?'bt-live-pulse 1.1s ease-in-out infinite':'none';
      forceStart.textContent=fullLive?'⚡ AUTO TRADING ARMED':'⚡ FORCE START AUTO TRADING';
      forceStart.style.opacity=fullLive?'.85':'1';
      actionStatus.textContent=fullLive
        ?'🟢 LIVE · NETLIFY AUTO TRADER ARMED · '+(live.heartbeat?.status||'WAITING FOR SIGNAL').replaceAll('_',' ')
        :live.schedulerHeartbeat?.status==='FAILED'?'NETLIFY SCHEDULER ERROR · '+String(live.schedulerHeartbeat.reason||'UNKNOWN').replaceAll('_',' ')
        :protectionOnly?'EXIT-ONLY PROTECTION IS ARMED · use yellow FORCE START AUTO TRADING to enable Pro Scalper entries.':'Yellow FORCE START AUTO TRADING arms Pro Scalper. Green START PROTECTION only protects existing positions.';
      actionStatus.style.color=fullLive||protectionOnly?'#4ade80':'#cbd5e1';
      accountList.replaceChildren();
      if(d.manualPositionsError){
        const err=document.createElement('small');err.textContent='Kalshi position read unavailable: '+d.manualPositionsError;err.style.color='#fbbf24';accountList.append(err);
      }else if(!Array.isArray(d.manualPositions)||!d.manualPositions.length){
        const empty=document.createElement('small');empty.textContent='No open Kalshi positions detected. Live auto trading can still be armed; the account will be checked again automatically.';empty.style.cssText='display:block;padding:9px;border:1px solid #334155;border-radius:9px;color:#cbd5e1';accountList.append(empty);
      }else{
        let totalCents=0,valued=0,totalQty=0;
        for(const p of d.manualPositions){
          const side=String(p.side||'').toLowerCase(),bid=Number(p.bidCents),qty=Number(p.qty)||0,pnl=Number(p.estimatedPnlCents);
          const fresh=Number.isFinite(p.quoteAt)&&Date.now()-p.quoteAt>=0&&Date.now()-p.quoteAt<=15000&&Number.isFinite(bid)&&bid>0;
          const card=document.createElement('div');card.style.cssText='margin:8px 0;padding:10px;border:1px solid #475569;border-radius:10px;background:#0b1220';
          const name=document.createElement('strong');name.textContent=p.ticker+' · '+side.toUpperCase();
          const value=document.createElement('strong');value.textContent=fresh&&Number.isFinite(pnl)?(pnl>=0?'+':'−')+'$'+(Math.abs(pnl)/100).toFixed(2):'WAITING FOR FRESH BID';value.style.cssText='display:block;font-size:22px;color:'+(pnl>=0?'#4ade80':'#fda4af');
          const detail=document.createElement('small');detail.textContent='ENTRY '+(Number.isFinite(Number(p.entryCents))?Number(p.entryCents).toFixed(1)+'¢':'—')+' · LIVE BID '+(fresh?bid.toFixed(1)+'¢':'—')+' · '+qty+' contracts';
          card.append(name,value,detail);accountList.append(card);
          if(fresh&&Number.isFinite(pnl)){totalCents+=pnl;valued++;}totalQty+=qty;
        }
        const total=document.createElement('p');total.textContent='TOTAL OPEN P&L '+(valued?(totalCents>=0?'+':'−')+'$'+(Math.abs(totalCents)/100).toFixed(2):'WAITING FOR LIVE BIDS')+' · '+totalQty+' contracts';accountList.append(total);
      }
    }catch(error){
      // A failed status read must not permanently disable START. The POST
      // endpoint performs its own owner, snapshot, risk and lock validation.
      forceStart.disabled=false;start.disabled=false;stop.disabled=true;liveState.textContent='● AUTO TRADING STATUS UNAVAILABLE';liveState.style.borderColor='#f59e0b';liveState.style.background='#78350f';
      actionStatus.textContent='STATUS UNAVAILABLE · '+error.message+' · Yellow FORCE START remains available; Netlify will validate the account before arming.';
      actionStatus.style.color='#fbbf24';
    }
  }
  async function protectionAction(action){
    const isStart=action==='protect-start',stopLive=action==='protect-stop'&&liveTraderEnabled;
    if((stop.disabled&&action==='protect-stop'&&!stopLive))return;
    if(isStart&&!window.confirm('START EXIT-ONLY PROTECTION? This manages verified existing positions; it does not open new trades.'))return;
    if(stopLive&&!window.confirm('STOP LIVE AUTO TRADING? New entries stop. Existing Kalshi positions are not automatically liquidated.'))return;
    if(!isStart&&!stopLive&&!window.confirm('STOP EXIT PROTECTION? Existing positions are not automatically liquidated.'))return;
    start.disabled=true;stop.disabled=true;
    actionStatus.textContent=isStart?'Starting exit-only position protection…':'Stopping live execution…';
    try{
      const endpoint=stopLive?'/.netlify/functions/netlify-auto-trader-control':'/.netlify/functions/kalshi-live-control';
      const serverAction=stopLive?'stop':action;
      const confirmation=isStart?'START_POSITION_PROTECTION':undefined;
      const response=await fetch(endpoint,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:serverAction,confirmation})});
      const data=await response.json();
      if(!response.ok)throw Error((data.error||'HTTP '+response.status)+(data.reason?' · '+data.reason:''));
      actionStatus.textContent=isStart?'🟢 EXIT-ONLY PROTECTION STARTED. Auto entries remain off.':'Live execution stopped. Existing positions were not liquidated.';
      actionStatus.style.color=isStart||stopLive?'#4ade80':'#fbbf24';
      await refreshProtectionButtons();
    }catch(error){actionStatus.textContent='ACTION FAILED: '+error.message;actionStatus.style.color='#fda4af';await refreshProtectionButtons();}
  }
  async function authenticateKalshi(){
    authenticate.disabled=true;
    actionStatus.textContent='CHECKING SAVED KALSHI CREDENTIALS · read-only authentication…';
    actionStatus.style.color='#bfdbfe';
    try{
      const statusResponse=await fetch('/.netlify/functions/kalshi-credentials',{credentials:'same-origin',cache:'no-store'});
      const status=await statusResponse.json();
      if(!statusResponse.ok)throw Error(status.error||'CREDENTIAL_STATUS_HTTP_'+statusResponse.status);
      if(!status.credentialsStored){
        throw Error(status.reason||'NO_ENCRYPTED_KALSHI_CREDENTIALS_SAVED · connect a newly generated Kalshi API key first.');
      }
      if(status.connected===true){
        actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
        actionStatus.style.color='#4ade80';
        return;
      }
      const response=await fetch('/.netlify/functions/kalshi-credentials',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'authenticate'})});
      const data=await response.json();
      if(!response.ok)throw Error(data.error||'KALSHI_AUTHENTICATION_FAILED');
      actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
      actionStatus.style.color='#4ade80';
    }catch(error){
      actionStatus.textContent='KALSHI AUTHENTICATION FAILED · '+error.message;
      actionStatus.style.color='#fda4af';
    }finally{authenticate.disabled=false;}
  }
  async function saveLiveEntryAmount(){
    const input=$('btLiveEntryAmount'),note=$('btLiveEntryAmountStatus'),button=$('btSaveLiveEntryAmount');
    const amount=Number(input?.value);
    if(!Number.isFinite(amount)||amount<0.01||amount>100){if(note)note.textContent='Enter an amount between $0.01 and $100.00.';return;}
    const cents=Math.round(amount*100);
    if(Math.abs(amount*100-cents)>1e-7){if(note)note.textContent='Use an amount with no more than two decimal places.';return;}
    button.disabled=true;if(note)note.textContent='Saving 
    forceStart.disabled=true;start.disabled=true;stop.disabled=true;
    actionStatus.textContent='VERIFYING KALSHI ACCOUNT · checking positions, risk limits and execution lock…';
    const postControl=async(action,extra={})=>{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
      const data=await response.json();
      if(!response.ok){const error=new Error(data.error||'HTTP '+response.status);error.code=data.error||'HTTP_'+response.status;error.detail=data.reason||null;throw error;}
      return data;
    };
    try{
      let data;
      try{
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }catch(firstError){
        const recoverable=['STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED','SETTLEMENT_MISMATCH','SETTLEMENT_REVENUE_MISMATCH'].includes(firstError.code);
        if(!recoverable)throw firstError;
        actionStatus.textContent='SAFE RECOVERY · checking Kalshi positions and resting orders before clearing stale bot history…';
        const flat=await postControl('force-flat-check');
        if(flat.verifiedFlat!==true)throw firstError;
        actionStatus.textContent='ACCOUNT VERIFIED FLAT · retrying FORCE START…';
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }
      actionStatus.textContent='🟢 LIVE AUTO TRADING ARMED · '+(data.status||'ARMED_WAITING')+' · stays on until STOP PROTECTION.';
      actionStatus.style.color='#4ade80';
    }catch(error){actionStatus.textContent='FORCE START FAILED · '+error.code+(error.detail?' · '+error.detail:'')+(error.message!==error.code?' · '+error.message:'');actionStatus.style.color='#fda4af';}
    await refreshProtectionButtons();
  }
  authenticate.addEventListener('click',authenticateKalshi);
  saveAmount.addEventListener('click',saveLiveEntryAmount);
  forceStart.addEventListener('click',forceStartAutoTrading);
  start.addEventListener('click',()=>protectionAction('protect-start'));
  stop.addEventListener('click',()=>protectionAction('protect-stop'));
  refreshProtectionButtons();setInterval(refreshProtectionButtons,60000);
  return panel;
}
function renderManualPositionPanel(){
 const panel=mountManualPositionPanel();if(!panel)return;
 repaintNetlifyBotTradeView();
 const status=$('btManualPositionStatus'),list=$('btManualPositionRows');
 const positions=readManualPositionsForPanel(),entries=Object.entries(positions).filter(([,p])=>p&&typeof p==='object');
 list.replaceChildren();
 const fresh=Number.isFinite(latestPositionQuoteAt)&&Date.now()-latestPositionQuoteAt>=0&&Date.now()-latestPositionQuoteAt<=15000;
 status.textContent=fresh?'● Kalshi quote feed updating · last batch '+Math.max(0,Math.floor((Date.now()-latestPositionQuoteAt)/1000))+'s ago':'⚠ Kalshi quote feed stale or unavailable · no current exit valuation';
 status.style.color=fresh?'#4ade80':'#fbbf24';
 let aggregatePnl=0,valuedPositions=0;
 if(!entries.length){const empty=document.createElement('p');empty.textContent='No local browser entries. Your actual Kalshi account positions are displayed above.';empty.style.fontSize='13px';list.append(empty);}
 for(const [asset,p] of entries){
  const card=document.createElement('article');card.style.cssText='padding:11px;margin:8px 0;border:1px solid #475569;border-radius:10px;background:#0b1220';
  const side=String(p.side||'').toLowerCase(),market=latestPositionQuotes.find(row=>row.asset===asset)?.market;
  const advice=positionAdvice(p,market,latestPositionQuoteAt,engineSignals.find(sig=>sig.asset===asset));
  const bid=market&&market.ticker===p.ticker?price(market,side==='up'?'yes_bid':'no_bid'):NaN;
  const bidFresh=fresh&&market?.ticker===p.ticker&&Number.isFinite(bid)&&bid>0;
  const entry=Number(p.entry),qty=Number(p.qty)||1,fees=Number(p.fees)||0;
  const estimated=bidFresh&&Number.isFinite(entry)?(bid-entry)*qty/100-fees:NaN;
  if(Number.isFinite(estimated)){aggregatePnl+=estimated;valuedPositions++;}
  const title=document.createElement('strong');title.textContent=asset+' · '+String(p.side||'').toUpperCase()+' · '+(p.ticker||'Contract not matched');title.style.cssText='display:block;font-size:14px';
  const pnl=document.createElement('div');pnl.style.cssText='margin:9px 0;padding:10px 12px;border:2px solid '+(Number.isFinite(estimated)?(estimated>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:12px;background:'+(Number.isFinite(estimated)?(estimated>=0?'#052e16':'#450a0a'):'#172033');
  const pnlLabel=document.createElement('span');pnlLabel.textContent='LIVE P&L';pnlLabel.style.cssText='display:block;font-size:11px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
  const pnlValue=document.createElement('strong');const pnlText=Number.isFinite(estimated)?((estimated>=0?'+':'−')+'$'+Math.abs(estimated).toFixed(2)):'—';pnlValue.textContent=pnlText;pnlValue.style.cssText='display:block;font-size:clamp(28px,5vw,40px);line-height:1.05;font-weight:1000;color:'+(Number.isFinite(estimated)?(estimated>=0?'#4ade80':'#fda4af'):'#cbd5e1');
  const pnlNote=document.createElement('small');pnlNote.textContent=bidFresh?'estimated at executable Kalshi bid · fees included':'waiting for fresh matching Kalshi bid';pnlNote.style.cssText='font-size:10px;color:#cbd5e1';
  pnl.append(pnlLabel,pnlValue,pnlNote);
  const quote=document.createElement('div');quote.style.cssText='margin-top:7px;font-size:13px;line-height:1.55';
  quote.textContent='ENTRY '+(Number.isFinite(entry)?entry.toFixed(1)+'¢':'—')+' · LIVE EXIT BID '+(bidFresh?bid.toFixed(1)+'¢':'STALE / NO MATCH')+' · QTY '+qty+' · quote age '+(bidFresh?Math.floor((Date.now()-latestPositionQuoteAt)/1000)+'s':'unverified');
  const decision=document.createElement('div');decision.style.cssText='margin-top:8px;padding:8px;border-radius:8px;font-weight:900;font-size:14px;background:#1e293b';
  const exitReady=bidFresh&&advice?.exit===true;decision.textContent=!bidFresh?'WAIT · LIVE BID NOT VERIFIED':advice?.action||'HOLD';decision.style.color=exitReady?'#fb7185':!bidFresh?'#fbbf24':'#a7f3d0';
  const explanation=document.createElement('small');explanation.style.cssText='display:block;margin-top:5px;font-size:11px;line-height:1.45;opacity:.9';
  explanation.textContent=exitReady?'EXIT SIGNAL · NOT EXECUTED BY THIS BROWSER TRACKER. '+(advice.reason||''):(advice?.reason||'Waiting for a fresh matching Kalshi bid.');
  card.append(title,pnl,quote,decision,explanation);list.append(card);
 }
 const total=document.createElement('div');total.style.cssText='margin:0 0 12px;padding:13px;border:2px solid '+(valuedPositions?(aggregatePnl>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:14px;background:'+(valuedPositions?(aggregatePnl>=0?'#052e16':'#450a0a'):'#172033');
 const totalLabel=document.createElement('div');totalLabel.textContent='TOTAL OPEN POSITION P&L';totalLabel.style.cssText='font-size:12px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
 const totalValue=document.createElement('strong');totalValue.textContent=valuedPositions?(aggregatePnl>=0?'+':'−')+'$'+Math.abs(aggregatePnl).toFixed(2):'—';totalValue.style.cssText='display:block;margin:3px 0;font-size:clamp(34px,6vw,48px);line-height:1.05;font-weight:1000;color:'+(valuedPositions?(aggregatePnl>=0?'#4ade80':'#fda4af'):'#cbd5e1');
 const totalNote=document.createElement('small');totalNote.textContent=valuedPositions?valuedPositions+' browser-tracked position(s) with fresh matching bids':'No browser-tracked position with a fresh matching bid';totalNote.style.cssText='font-size:10px;color:#cbd5e1';
 total.append(totalLabel,totalValue,totalNote);list.prepend(total);
 const history=readManualExitHistory();
 if(history.length){const heading=document.createElement('strong');heading.textContent='RECENT RECORDED EXITS';heading.style.cssText='display:block;margin:12px 0 5px;font-size:12px';list.append(heading);
  for(const item of history.slice(-5).reverse()){const row=document.createElement('small');row.style.cssText='display:block;padding:5px 0;border-top:1px solid #334155;font-size:11px';
   row.textContent=item.asset+' '+String(item.side).toUpperCase()+' · '+item.ticker+' · exit '+Number(item.exitCents).toFixed(1)+'¢ · '+(Number(item.pnl)>=0?'+':'−')+'$'+Math.abs(Number(item.pnl)).toFixed(2)+' · '+new Date(item.closedAt).toLocaleTimeString()+' · USER-REPORTED, NOT EXCHANGE-VERIFIED';list.append(row);}
 }
}
window.addEventListener('banktrades:premium-contracts',renderManualPositionPanel);
window.addEventListener('storage',event=>{if(event.key==='banktrades:manual-positions:v1'||event.key===manualExitHistoryKey)renderManualPositionPanel();});
document.addEventListener('DOMContentLoaded',renderManualPositionPanel);
setInterval(()=>{if(!document.hidden)renderManualPositionPanel()},1000);
})()
+(savedCents/100).toFixed(2)+' · daily spend, loss and exposure limits still apply.';
      const fullLive=live.enabled===true,protectionOnly=d.enabled===true&&d.protectionOnly===true;
      liveTraderEnabled=fullLive;
      forceStart.disabled=false;start.disabled=false;stop.disabled=!fullLive&&!protectionOnly&&!d.busy;
      liveState.textContent=fullLive?'● LIVE · AUTO TRADING ARMED':protectionOnly?'● EXIT-ONLY PROTECTION ARMED':'● AUTO TRADING NOT ARMED';
      liveState.style.borderColor=fullLive||protectionOnly?'#22c55e':'#f59e0b';liveState.style.background=fullLive||protectionOnly?'#14532d':'#78350f';liveState.style.animation=fullLive?'bt-live-pulse 1.1s ease-in-out infinite':'none';
      forceStart.textContent=fullLive?'⚡ AUTO TRADING ARMED':'⚡ FORCE START AUTO TRADING';
      forceStart.style.opacity=fullLive?'.85':'1';
      actionStatus.textContent=fullLive
        ?'🟢 LIVE · NETLIFY AUTO TRADER ARMED · '+(live.heartbeat?.status||'WAITING FOR SIGNAL').replaceAll('_',' ')
        :live.schedulerHeartbeat?.status==='FAILED'?'NETLIFY SCHEDULER ERROR · '+String(live.schedulerHeartbeat.reason||'UNKNOWN').replaceAll('_',' ')
        :protectionOnly?'EXIT-ONLY PROTECTION IS ARMED · use yellow FORCE START AUTO TRADING to enable Pro Scalper entries.':'Yellow FORCE START AUTO TRADING arms Pro Scalper. Green START PROTECTION only protects existing positions.';
      actionStatus.style.color=fullLive||protectionOnly?'#4ade80':'#cbd5e1';
      accountList.replaceChildren();
      if(d.manualPositionsError){
        const err=document.createElement('small');err.textContent='Kalshi position read unavailable: '+d.manualPositionsError;err.style.color='#fbbf24';accountList.append(err);
      }else if(!Array.isArray(d.manualPositions)||!d.manualPositions.length){
        const empty=document.createElement('small');empty.textContent='No open Kalshi positions detected. Live auto trading can still be armed; the account will be checked again automatically.';empty.style.cssText='display:block;padding:9px;border:1px solid #334155;border-radius:9px;color:#cbd5e1';accountList.append(empty);
      }else{
        let totalCents=0,valued=0,totalQty=0;
        for(const p of d.manualPositions){
          const side=String(p.side||'').toLowerCase(),bid=Number(p.bidCents),qty=Number(p.qty)||0,pnl=Number(p.estimatedPnlCents);
          const fresh=Number.isFinite(p.quoteAt)&&Date.now()-p.quoteAt>=0&&Date.now()-p.quoteAt<=15000&&Number.isFinite(bid)&&bid>0;
          const card=document.createElement('div');card.style.cssText='margin:8px 0;padding:10px;border:1px solid #475569;border-radius:10px;background:#0b1220';
          const name=document.createElement('strong');name.textContent=p.ticker+' · '+side.toUpperCase();
          const value=document.createElement('strong');value.textContent=fresh&&Number.isFinite(pnl)?(pnl>=0?'+':'−')+'$'+(Math.abs(pnl)/100).toFixed(2):'WAITING FOR FRESH BID';value.style.cssText='display:block;font-size:22px;color:'+(pnl>=0?'#4ade80':'#fda4af');
          const detail=document.createElement('small');detail.textContent='ENTRY '+(Number.isFinite(Number(p.entryCents))?Number(p.entryCents).toFixed(1)+'¢':'—')+' · LIVE BID '+(fresh?bid.toFixed(1)+'¢':'—')+' · '+qty+' contracts';
          card.append(name,value,detail);accountList.append(card);
          if(fresh&&Number.isFinite(pnl)){totalCents+=pnl;valued++;}totalQty+=qty;
        }
        const total=document.createElement('p');total.textContent='TOTAL OPEN P&L '+(valued?(totalCents>=0?'+':'−')+'$'+(Math.abs(totalCents)/100).toFixed(2):'WAITING FOR LIVE BIDS')+' · '+totalQty+' contracts';accountList.append(total);
      }
    }catch(error){
      // A failed status read must not permanently disable START. The POST
      // endpoint performs its own owner, snapshot, risk and lock validation.
      forceStart.disabled=false;start.disabled=false;stop.disabled=true;liveState.textContent='● AUTO TRADING STATUS UNAVAILABLE';liveState.style.borderColor='#f59e0b';liveState.style.background='#78350f';
      actionStatus.textContent='STATUS UNAVAILABLE · '+error.message+' · Yellow FORCE START remains available; Netlify will validate the account before arming.';
      actionStatus.style.color='#fbbf24';
    }
  }
  async function protectionAction(action){
    const isStart=action==='protect-start',stopLive=action==='protect-stop'&&liveTraderEnabled;
    if((stop.disabled&&action==='protect-stop'&&!stopLive))return;
    if(isStart&&!window.confirm('START EXIT-ONLY PROTECTION? This manages verified existing positions; it does not open new trades.'))return;
    if(stopLive&&!window.confirm('STOP LIVE AUTO TRADING? New entries stop. Existing Kalshi positions are not automatically liquidated.'))return;
    if(!isStart&&!stopLive&&!window.confirm('STOP EXIT PROTECTION? Existing positions are not automatically liquidated.'))return;
    start.disabled=true;stop.disabled=true;
    actionStatus.textContent=isStart?'Starting exit-only position protection…':'Stopping live execution…';
    try{
      const endpoint=stopLive?'/.netlify/functions/netlify-auto-trader-control':'/.netlify/functions/kalshi-live-control';
      const serverAction=stopLive?'stop':action;
      const confirmation=isStart?'START_POSITION_PROTECTION':undefined;
      const response=await fetch(endpoint,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:serverAction,confirmation})});
      const data=await response.json();
      if(!response.ok)throw Error((data.error||'HTTP '+response.status)+(data.reason?' · '+data.reason:''));
      actionStatus.textContent=isStart?'🟢 EXIT-ONLY PROTECTION STARTED. Auto entries remain off.':'Live execution stopped. Existing positions were not liquidated.';
      actionStatus.style.color=isStart||stopLive?'#4ade80':'#fbbf24';
      await refreshProtectionButtons();
    }catch(error){actionStatus.textContent='ACTION FAILED: '+error.message;actionStatus.style.color='#fda4af';await refreshProtectionButtons();}
  }
  async function authenticateKalshi(){
    authenticate.disabled=true;
    actionStatus.textContent='CHECKING SAVED KALSHI CREDENTIALS · read-only authentication…';
    actionStatus.style.color='#bfdbfe';
    try{
      const statusResponse=await fetch('/.netlify/functions/kalshi-credentials',{credentials:'same-origin',cache:'no-store'});
      const status=await statusResponse.json();
      if(!statusResponse.ok)throw Error(status.error||'CREDENTIAL_STATUS_HTTP_'+statusResponse.status);
      if(!status.credentialsStored){
        throw Error(status.reason||'NO_ENCRYPTED_KALSHI_CREDENTIALS_SAVED · connect a newly generated Kalshi API key first.');
      }
      if(status.connected===true){
        actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
        actionStatus.style.color='#4ade80';
        return;
      }
      const response=await fetch('/.netlify/functions/kalshi-credentials',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'authenticate'})});
      const data=await response.json();
      if(!response.ok)throw Error(data.error||'KALSHI_AUTHENTICATION_FAILED');
      actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
      actionStatus.style.color='#4ade80';
    }catch(error){
      actionStatus.textContent='KALSHI AUTHENTICATION FAILED · '+error.message;
      actionStatus.style.color='#fda4af';
    }finally{authenticate.disabled=false;}
  }
  async function forceStartAutoTrading(){
    if(liveTraderEnabled){actionStatus.textContent='LIVE AUTO TRADING IS ALREADY ARMED · waiting for Pro Scalper signals.';actionStatus.style.color='#4ade80';return;}
    if(!window.confirm('FORCE START LIVE AUTO TRADING? It follows qualified Pro Scalper signals until STOP PROTECTION. Limits remain $1/order, $5 daily spend, $3 daily loss, one open position, $5 maximum exposure.'))return;
    forceStart.disabled=true;start.disabled=true;stop.disabled=true;
    actionStatus.textContent='VERIFYING KALSHI ACCOUNT · checking positions, risk limits and execution lock…';
    const postControl=async(action,extra={})=>{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
      const data=await response.json();
      if(!response.ok){const error=new Error(data.error||'HTTP '+response.status);error.code=data.error||'HTTP_'+response.status;error.detail=data.reason||null;throw error;}
      return data;
    };
    try{
      let data;
      try{
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }catch(firstError){
        const recoverable=['STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED','SETTLEMENT_MISMATCH','SETTLEMENT_REVENUE_MISMATCH'].includes(firstError.code);
        if(!recoverable)throw firstError;
        actionStatus.textContent='SAFE RECOVERY · checking Kalshi positions and resting orders before clearing stale bot history…';
        const flat=await postControl('force-flat-check');
        if(flat.verifiedFlat!==true)throw firstError;
        actionStatus.textContent='ACCOUNT VERIFIED FLAT · retrying FORCE START…';
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }
      actionStatus.textContent='🟢 LIVE AUTO TRADING ARMED · '+(data.status||'ARMED_WAITING')+' · stays on until STOP PROTECTION.';
      actionStatus.style.color='#4ade80';
    }catch(error){actionStatus.textContent='FORCE START FAILED · '+error.code+(error.detail?' · '+error.detail:'')+(error.message!==error.code?' · '+error.message:'');actionStatus.style.color='#fda4af';}
    await refreshProtectionButtons();
  }
  authenticate.addEventListener('click',authenticateKalshi);
  forceStart.addEventListener('click',forceStartAutoTrading);
  start.addEventListener('click',()=>protectionAction('protect-start'));
  stop.addEventListener('click',()=>protectionAction('protect-stop'));
  refreshProtectionButtons();setInterval(refreshProtectionButtons,60000);
  return panel;
}
function renderManualPositionPanel(){
 const panel=mountManualPositionPanel();if(!panel)return;
 repaintNetlifyBotTradeView();
 const status=$('btManualPositionStatus'),list=$('btManualPositionRows');
 const positions=readManualPositionsForPanel(),entries=Object.entries(positions).filter(([,p])=>p&&typeof p==='object');
 list.replaceChildren();
 const fresh=Number.isFinite(latestPositionQuoteAt)&&Date.now()-latestPositionQuoteAt>=0&&Date.now()-latestPositionQuoteAt<=15000;
 status.textContent=fresh?'● Kalshi quote feed updating · last batch '+Math.max(0,Math.floor((Date.now()-latestPositionQuoteAt)/1000))+'s ago':'⚠ Kalshi quote feed stale or unavailable · no current exit valuation';
 status.style.color=fresh?'#4ade80':'#fbbf24';
 let aggregatePnl=0,valuedPositions=0;
 if(!entries.length){const empty=document.createElement('p');empty.textContent='No local browser entries. Your actual Kalshi account positions are displayed above.';empty.style.fontSize='13px';list.append(empty);}
 for(const [asset,p] of entries){
  const card=document.createElement('article');card.style.cssText='padding:11px;margin:8px 0;border:1px solid #475569;border-radius:10px;background:#0b1220';
  const side=String(p.side||'').toLowerCase(),market=latestPositionQuotes.find(row=>row.asset===asset)?.market;
  const advice=positionAdvice(p,market,latestPositionQuoteAt,engineSignals.find(sig=>sig.asset===asset));
  const bid=market&&market.ticker===p.ticker?price(market,side==='up'?'yes_bid':'no_bid'):NaN;
  const bidFresh=fresh&&market?.ticker===p.ticker&&Number.isFinite(bid)&&bid>0;
  const entry=Number(p.entry),qty=Number(p.qty)||1,fees=Number(p.fees)||0;
  const estimated=bidFresh&&Number.isFinite(entry)?(bid-entry)*qty/100-fees:NaN;
  if(Number.isFinite(estimated)){aggregatePnl+=estimated;valuedPositions++;}
  const title=document.createElement('strong');title.textContent=asset+' · '+String(p.side||'').toUpperCase()+' · '+(p.ticker||'Contract not matched');title.style.cssText='display:block;font-size:14px';
  const pnl=document.createElement('div');pnl.style.cssText='margin:9px 0;padding:10px 12px;border:2px solid '+(Number.isFinite(estimated)?(estimated>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:12px;background:'+(Number.isFinite(estimated)?(estimated>=0?'#052e16':'#450a0a'):'#172033');
  const pnlLabel=document.createElement('span');pnlLabel.textContent='LIVE P&L';pnlLabel.style.cssText='display:block;font-size:11px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
  const pnlValue=document.createElement('strong');const pnlText=Number.isFinite(estimated)?((estimated>=0?'+':'−')+'$'+Math.abs(estimated).toFixed(2)):'—';pnlValue.textContent=pnlText;pnlValue.style.cssText='display:block;font-size:clamp(28px,5vw,40px);line-height:1.05;font-weight:1000;color:'+(Number.isFinite(estimated)?(estimated>=0?'#4ade80':'#fda4af'):'#cbd5e1');
  const pnlNote=document.createElement('small');pnlNote.textContent=bidFresh?'estimated at executable Kalshi bid · fees included':'waiting for fresh matching Kalshi bid';pnlNote.style.cssText='font-size:10px;color:#cbd5e1';
  pnl.append(pnlLabel,pnlValue,pnlNote);
  const quote=document.createElement('div');quote.style.cssText='margin-top:7px;font-size:13px;line-height:1.55';
  quote.textContent='ENTRY '+(Number.isFinite(entry)?entry.toFixed(1)+'¢':'—')+' · LIVE EXIT BID '+(bidFresh?bid.toFixed(1)+'¢':'STALE / NO MATCH')+' · QTY '+qty+' · quote age '+(bidFresh?Math.floor((Date.now()-latestPositionQuoteAt)/1000)+'s':'unverified');
  const decision=document.createElement('div');decision.style.cssText='margin-top:8px;padding:8px;border-radius:8px;font-weight:900;font-size:14px;background:#1e293b';
  const exitReady=bidFresh&&advice?.exit===true;decision.textContent=!bidFresh?'WAIT · LIVE BID NOT VERIFIED':advice?.action||'HOLD';decision.style.color=exitReady?'#fb7185':!bidFresh?'#fbbf24':'#a7f3d0';
  const explanation=document.createElement('small');explanation.style.cssText='display:block;margin-top:5px;font-size:11px;line-height:1.45;opacity:.9';
  explanation.textContent=exitReady?'EXIT SIGNAL · NOT EXECUTED BY THIS BROWSER TRACKER. '+(advice.reason||''):(advice?.reason||'Waiting for a fresh matching Kalshi bid.');
  card.append(title,pnl,quote,decision,explanation);list.append(card);
 }
 const total=document.createElement('div');total.style.cssText='margin:0 0 12px;padding:13px;border:2px solid '+(valuedPositions?(aggregatePnl>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:14px;background:'+(valuedPositions?(aggregatePnl>=0?'#052e16':'#450a0a'):'#172033');
 const totalLabel=document.createElement('div');totalLabel.textContent='TOTAL OPEN POSITION P&L';totalLabel.style.cssText='font-size:12px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
 const totalValue=document.createElement('strong');totalValue.textContent=valuedPositions?(aggregatePnl>=0?'+':'−')+'$'+Math.abs(aggregatePnl).toFixed(2):'—';totalValue.style.cssText='display:block;margin:3px 0;font-size:clamp(34px,6vw,48px);line-height:1.05;font-weight:1000;color:'+(valuedPositions?(aggregatePnl>=0?'#4ade80':'#fda4af'):'#cbd5e1');
 const totalNote=document.createElement('small');totalNote.textContent=valuedPositions?valuedPositions+' browser-tracked position(s) with fresh matching bids':'No browser-tracked position with a fresh matching bid';totalNote.style.cssText='font-size:10px;color:#cbd5e1';
 total.append(totalLabel,totalValue,totalNote);list.prepend(total);
 const history=readManualExitHistory();
 if(history.length){const heading=document.createElement('strong');heading.textContent='RECENT RECORDED EXITS';heading.style.cssText='display:block;margin:12px 0 5px;font-size:12px';list.append(heading);
  for(const item of history.slice(-5).reverse()){const row=document.createElement('small');row.style.cssText='display:block;padding:5px 0;border-top:1px solid #334155;font-size:11px';
   row.textContent=item.asset+' '+String(item.side).toUpperCase()+' · '+item.ticker+' · exit '+Number(item.exitCents).toFixed(1)+'¢ · '+(Number(item.pnl)>=0?'+':'−')+'$'+Math.abs(Number(item.pnl)).toFixed(2)+' · '+new Date(item.closedAt).toLocaleTimeString()+' · USER-REPORTED, NOT EXCHANGE-VERIFIED';list.append(row);}
 }
}
window.addEventListener('banktrades:premium-contracts',renderManualPositionPanel);
window.addEventListener('storage',event=>{if(event.key==='banktrades:manual-positions:v1'||event.key===manualExitHistoryKey)renderManualPositionPanel();});
document.addEventListener('DOMContentLoaded',renderManualPositionPanel);
setInterval(()=>{if(!document.hidden)renderManualPositionPanel()},1000);
})()
+(cents/100).toFixed(2)+' per Pro Scalper trade…';
    try{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'set-entry-amount',amountCents:cents})});
      const data=await response.json();if(!response.ok)throw Error(data.error||'HTTP_'+response.status);
      if(note)note.textContent='SAVED · 
    forceStart.disabled=true;start.disabled=true;stop.disabled=true;
    actionStatus.textContent='VERIFYING KALSHI ACCOUNT · checking positions, risk limits and execution lock…';
    const postControl=async(action,extra={})=>{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
      const data=await response.json();
      if(!response.ok){const error=new Error(data.error||'HTTP '+response.status);error.code=data.error||'HTTP_'+response.status;error.detail=data.reason||null;throw error;}
      return data;
    };
    try{
      let data;
      try{
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }catch(firstError){
        const recoverable=['STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED','SETTLEMENT_MISMATCH','SETTLEMENT_REVENUE_MISMATCH'].includes(firstError.code);
        if(!recoverable)throw firstError;
        actionStatus.textContent='SAFE RECOVERY · checking Kalshi positions and resting orders before clearing stale bot history…';
        const flat=await postControl('force-flat-check');
        if(flat.verifiedFlat!==true)throw firstError;
        actionStatus.textContent='ACCOUNT VERIFIED FLAT · retrying FORCE START…';
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }
      actionStatus.textContent='🟢 LIVE AUTO TRADING ARMED · '+(data.status||'ARMED_WAITING')+' · stays on until STOP PROTECTION.';
      actionStatus.style.color='#4ade80';
    }catch(error){actionStatus.textContent='FORCE START FAILED · '+error.code+(error.detail?' · '+error.detail:'')+(error.message!==error.code?' · '+error.message:'');actionStatus.style.color='#fda4af';}
    await refreshProtectionButtons();
  }
  authenticate.addEventListener('click',authenticateKalshi);
  forceStart.addEventListener('click',forceStartAutoTrading);
  start.addEventListener('click',()=>protectionAction('protect-start'));
  stop.addEventListener('click',()=>protectionAction('protect-stop'));
  refreshProtectionButtons();setInterval(refreshProtectionButtons,60000);
  return panel;
}
function renderManualPositionPanel(){
 const panel=mountManualPositionPanel();if(!panel)return;
 repaintNetlifyBotTradeView();
 const status=$('btManualPositionStatus'),list=$('btManualPositionRows');
 const positions=readManualPositionsForPanel(),entries=Object.entries(positions).filter(([,p])=>p&&typeof p==='object');
 list.replaceChildren();
 const fresh=Number.isFinite(latestPositionQuoteAt)&&Date.now()-latestPositionQuoteAt>=0&&Date.now()-latestPositionQuoteAt<=15000;
 status.textContent=fresh?'● Kalshi quote feed updating · last batch '+Math.max(0,Math.floor((Date.now()-latestPositionQuoteAt)/1000))+'s ago':'⚠ Kalshi quote feed stale or unavailable · no current exit valuation';
 status.style.color=fresh?'#4ade80':'#fbbf24';
 let aggregatePnl=0,valuedPositions=0;
 if(!entries.length){const empty=document.createElement('p');empty.textContent='No local browser entries. Your actual Kalshi account positions are displayed above.';empty.style.fontSize='13px';list.append(empty);}
 for(const [asset,p] of entries){
  const card=document.createElement('article');card.style.cssText='padding:11px;margin:8px 0;border:1px solid #475569;border-radius:10px;background:#0b1220';
  const side=String(p.side||'').toLowerCase(),market=latestPositionQuotes.find(row=>row.asset===asset)?.market;
  const advice=positionAdvice(p,market,latestPositionQuoteAt,engineSignals.find(sig=>sig.asset===asset));
  const bid=market&&market.ticker===p.ticker?price(market,side==='up'?'yes_bid':'no_bid'):NaN;
  const bidFresh=fresh&&market?.ticker===p.ticker&&Number.isFinite(bid)&&bid>0;
  const entry=Number(p.entry),qty=Number(p.qty)||1,fees=Number(p.fees)||0;
  const estimated=bidFresh&&Number.isFinite(entry)?(bid-entry)*qty/100-fees:NaN;
  if(Number.isFinite(estimated)){aggregatePnl+=estimated;valuedPositions++;}
  const title=document.createElement('strong');title.textContent=asset+' · '+String(p.side||'').toUpperCase()+' · '+(p.ticker||'Contract not matched');title.style.cssText='display:block;font-size:14px';
  const pnl=document.createElement('div');pnl.style.cssText='margin:9px 0;padding:10px 12px;border:2px solid '+(Number.isFinite(estimated)?(estimated>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:12px;background:'+(Number.isFinite(estimated)?(estimated>=0?'#052e16':'#450a0a'):'#172033');
  const pnlLabel=document.createElement('span');pnlLabel.textContent='LIVE P&L';pnlLabel.style.cssText='display:block;font-size:11px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
  const pnlValue=document.createElement('strong');const pnlText=Number.isFinite(estimated)?((estimated>=0?'+':'−')+'$'+Math.abs(estimated).toFixed(2)):'—';pnlValue.textContent=pnlText;pnlValue.style.cssText='display:block;font-size:clamp(28px,5vw,40px);line-height:1.05;font-weight:1000;color:'+(Number.isFinite(estimated)?(estimated>=0?'#4ade80':'#fda4af'):'#cbd5e1');
  const pnlNote=document.createElement('small');pnlNote.textContent=bidFresh?'estimated at executable Kalshi bid · fees included':'waiting for fresh matching Kalshi bid';pnlNote.style.cssText='font-size:10px;color:#cbd5e1';
  pnl.append(pnlLabel,pnlValue,pnlNote);
  const quote=document.createElement('div');quote.style.cssText='margin-top:7px;font-size:13px;line-height:1.55';
  quote.textContent='ENTRY '+(Number.isFinite(entry)?entry.toFixed(1)+'¢':'—')+' · LIVE EXIT BID '+(bidFresh?bid.toFixed(1)+'¢':'STALE / NO MATCH')+' · QTY '+qty+' · quote age '+(bidFresh?Math.floor((Date.now()-latestPositionQuoteAt)/1000)+'s':'unverified');
  const decision=document.createElement('div');decision.style.cssText='margin-top:8px;padding:8px;border-radius:8px;font-weight:900;font-size:14px;background:#1e293b';
  const exitReady=bidFresh&&advice?.exit===true;decision.textContent=!bidFresh?'WAIT · LIVE BID NOT VERIFIED':advice?.action||'HOLD';decision.style.color=exitReady?'#fb7185':!bidFresh?'#fbbf24':'#a7f3d0';
  const explanation=document.createElement('small');explanation.style.cssText='display:block;margin-top:5px;font-size:11px;line-height:1.45;opacity:.9';
  explanation.textContent=exitReady?'EXIT SIGNAL · NOT EXECUTED BY THIS BROWSER TRACKER. '+(advice.reason||''):(advice?.reason||'Waiting for a fresh matching Kalshi bid.');
  card.append(title,pnl,quote,decision,explanation);list.append(card);
 }
 const total=document.createElement('div');total.style.cssText='margin:0 0 12px;padding:13px;border:2px solid '+(valuedPositions?(aggregatePnl>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:14px;background:'+(valuedPositions?(aggregatePnl>=0?'#052e16':'#450a0a'):'#172033');
 const totalLabel=document.createElement('div');totalLabel.textContent='TOTAL OPEN POSITION P&L';totalLabel.style.cssText='font-size:12px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
 const totalValue=document.createElement('strong');totalValue.textContent=valuedPositions?(aggregatePnl>=0?'+':'−')+'$'+Math.abs(aggregatePnl).toFixed(2):'—';totalValue.style.cssText='display:block;margin:3px 0;font-size:clamp(34px,6vw,48px);line-height:1.05;font-weight:1000;color:'+(valuedPositions?(aggregatePnl>=0?'#4ade80':'#fda4af'):'#cbd5e1');
 const totalNote=document.createElement('small');totalNote.textContent=valuedPositions?valuedPositions+' browser-tracked position(s) with fresh matching bids':'No browser-tracked position with a fresh matching bid';totalNote.style.cssText='font-size:10px;color:#cbd5e1';
 total.append(totalLabel,totalValue,totalNote);list.prepend(total);
 const history=readManualExitHistory();
 if(history.length){const heading=document.createElement('strong');heading.textContent='RECENT RECORDED EXITS';heading.style.cssText='display:block;margin:12px 0 5px;font-size:12px';list.append(heading);
  for(const item of history.slice(-5).reverse()){const row=document.createElement('small');row.style.cssText='display:block;padding:5px 0;border-top:1px solid #334155;font-size:11px';
   row.textContent=item.asset+' '+String(item.side).toUpperCase()+' · '+item.ticker+' · exit '+Number(item.exitCents).toFixed(1)+'¢ · '+(Number(item.pnl)>=0?'+':'−')+'$'+Math.abs(Number(item.pnl)).toFixed(2)+' · '+new Date(item.closedAt).toLocaleTimeString()+' · USER-REPORTED, NOT EXCHANGE-VERIFIED';list.append(row);}
 }
}
window.addEventListener('banktrades:premium-contracts',renderManualPositionPanel);
window.addEventListener('storage',event=>{if(event.key==='banktrades:manual-positions:v1'||event.key===manualExitHistoryKey)renderManualPositionPanel();});
document.addEventListener('DOMContentLoaded',renderManualPositionPanel);
setInterval(()=>{if(!document.hidden)renderManualPositionPanel()},1000);
})()
+(savedCents/100).toFixed(2)+' · daily spend, loss and exposure limits still apply.';
      const fullLive=live.enabled===true,protectionOnly=d.enabled===true&&d.protectionOnly===true;
      liveTraderEnabled=fullLive;
      forceStart.disabled=false;start.disabled=false;stop.disabled=!fullLive&&!protectionOnly&&!d.busy;
      liveState.textContent=fullLive?'● LIVE · AUTO TRADING ARMED':protectionOnly?'● EXIT-ONLY PROTECTION ARMED':'● AUTO TRADING NOT ARMED';
      liveState.style.borderColor=fullLive||protectionOnly?'#22c55e':'#f59e0b';liveState.style.background=fullLive||protectionOnly?'#14532d':'#78350f';liveState.style.animation=fullLive?'bt-live-pulse 1.1s ease-in-out infinite':'none';
      forceStart.textContent=fullLive?'⚡ AUTO TRADING ARMED':'⚡ FORCE START AUTO TRADING';
      forceStart.style.opacity=fullLive?'.85':'1';
      actionStatus.textContent=fullLive
        ?'🟢 LIVE · NETLIFY AUTO TRADER ARMED · '+(live.heartbeat?.status||'WAITING FOR SIGNAL').replaceAll('_',' ')
        :live.schedulerHeartbeat?.status==='FAILED'?'NETLIFY SCHEDULER ERROR · '+String(live.schedulerHeartbeat.reason||'UNKNOWN').replaceAll('_',' ')
        :protectionOnly?'EXIT-ONLY PROTECTION IS ARMED · use yellow FORCE START AUTO TRADING to enable Pro Scalper entries.':'Yellow FORCE START AUTO TRADING arms Pro Scalper. Green START PROTECTION only protects existing positions.';
      actionStatus.style.color=fullLive||protectionOnly?'#4ade80':'#cbd5e1';
      accountList.replaceChildren();
      if(d.manualPositionsError){
        const err=document.createElement('small');err.textContent='Kalshi position read unavailable: '+d.manualPositionsError;err.style.color='#fbbf24';accountList.append(err);
      }else if(!Array.isArray(d.manualPositions)||!d.manualPositions.length){
        const empty=document.createElement('small');empty.textContent='No open Kalshi positions detected. Live auto trading can still be armed; the account will be checked again automatically.';empty.style.cssText='display:block;padding:9px;border:1px solid #334155;border-radius:9px;color:#cbd5e1';accountList.append(empty);
      }else{
        let totalCents=0,valued=0,totalQty=0;
        for(const p of d.manualPositions){
          const side=String(p.side||'').toLowerCase(),bid=Number(p.bidCents),qty=Number(p.qty)||0,pnl=Number(p.estimatedPnlCents);
          const fresh=Number.isFinite(p.quoteAt)&&Date.now()-p.quoteAt>=0&&Date.now()-p.quoteAt<=15000&&Number.isFinite(bid)&&bid>0;
          const card=document.createElement('div');card.style.cssText='margin:8px 0;padding:10px;border:1px solid #475569;border-radius:10px;background:#0b1220';
          const name=document.createElement('strong');name.textContent=p.ticker+' · '+side.toUpperCase();
          const value=document.createElement('strong');value.textContent=fresh&&Number.isFinite(pnl)?(pnl>=0?'+':'−')+'$'+(Math.abs(pnl)/100).toFixed(2):'WAITING FOR FRESH BID';value.style.cssText='display:block;font-size:22px;color:'+(pnl>=0?'#4ade80':'#fda4af');
          const detail=document.createElement('small');detail.textContent='ENTRY '+(Number.isFinite(Number(p.entryCents))?Number(p.entryCents).toFixed(1)+'¢':'—')+' · LIVE BID '+(fresh?bid.toFixed(1)+'¢':'—')+' · '+qty+' contracts';
          card.append(name,value,detail);accountList.append(card);
          if(fresh&&Number.isFinite(pnl)){totalCents+=pnl;valued++;}totalQty+=qty;
        }
        const total=document.createElement('p');total.textContent='TOTAL OPEN P&L '+(valued?(totalCents>=0?'+':'−')+'$'+(Math.abs(totalCents)/100).toFixed(2):'WAITING FOR LIVE BIDS')+' · '+totalQty+' contracts';accountList.append(total);
      }
    }catch(error){
      // A failed status read must not permanently disable START. The POST
      // endpoint performs its own owner, snapshot, risk and lock validation.
      forceStart.disabled=false;start.disabled=false;stop.disabled=true;liveState.textContent='● AUTO TRADING STATUS UNAVAILABLE';liveState.style.borderColor='#f59e0b';liveState.style.background='#78350f';
      actionStatus.textContent='STATUS UNAVAILABLE · '+error.message+' · Yellow FORCE START remains available; Netlify will validate the account before arming.';
      actionStatus.style.color='#fbbf24';
    }
  }
  async function protectionAction(action){
    const isStart=action==='protect-start',stopLive=action==='protect-stop'&&liveTraderEnabled;
    if((stop.disabled&&action==='protect-stop'&&!stopLive))return;
    if(isStart&&!window.confirm('START EXIT-ONLY PROTECTION? This manages verified existing positions; it does not open new trades.'))return;
    if(stopLive&&!window.confirm('STOP LIVE AUTO TRADING? New entries stop. Existing Kalshi positions are not automatically liquidated.'))return;
    if(!isStart&&!stopLive&&!window.confirm('STOP EXIT PROTECTION? Existing positions are not automatically liquidated.'))return;
    start.disabled=true;stop.disabled=true;
    actionStatus.textContent=isStart?'Starting exit-only position protection…':'Stopping live execution…';
    try{
      const endpoint=stopLive?'/.netlify/functions/netlify-auto-trader-control':'/.netlify/functions/kalshi-live-control';
      const serverAction=stopLive?'stop':action;
      const confirmation=isStart?'START_POSITION_PROTECTION':undefined;
      const response=await fetch(endpoint,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:serverAction,confirmation})});
      const data=await response.json();
      if(!response.ok)throw Error((data.error||'HTTP '+response.status)+(data.reason?' · '+data.reason:''));
      actionStatus.textContent=isStart?'🟢 EXIT-ONLY PROTECTION STARTED. Auto entries remain off.':'Live execution stopped. Existing positions were not liquidated.';
      actionStatus.style.color=isStart||stopLive?'#4ade80':'#fbbf24';
      await refreshProtectionButtons();
    }catch(error){actionStatus.textContent='ACTION FAILED: '+error.message;actionStatus.style.color='#fda4af';await refreshProtectionButtons();}
  }
  async function authenticateKalshi(){
    authenticate.disabled=true;
    actionStatus.textContent='CHECKING SAVED KALSHI CREDENTIALS · read-only authentication…';
    actionStatus.style.color='#bfdbfe';
    try{
      const statusResponse=await fetch('/.netlify/functions/kalshi-credentials',{credentials:'same-origin',cache:'no-store'});
      const status=await statusResponse.json();
      if(!statusResponse.ok)throw Error(status.error||'CREDENTIAL_STATUS_HTTP_'+statusResponse.status);
      if(!status.credentialsStored){
        throw Error(status.reason||'NO_ENCRYPTED_KALSHI_CREDENTIALS_SAVED · connect a newly generated Kalshi API key first.');
      }
      if(status.connected===true){
        actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
        actionStatus.style.color='#4ade80';
        return;
      }
      const response=await fetch('/.netlify/functions/kalshi-credentials',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'authenticate'})});
      const data=await response.json();
      if(!response.ok)throw Error(data.error||'KALSHI_AUTHENTICATION_FAILED');
      actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
      actionStatus.style.color='#4ade80';
    }catch(error){
      actionStatus.textContent='KALSHI AUTHENTICATION FAILED · '+error.message;
      actionStatus.style.color='#fda4af';
    }finally{authenticate.disabled=false;}
  }
  async function forceStartAutoTrading(){
    if(liveTraderEnabled){actionStatus.textContent='LIVE AUTO TRADING IS ALREADY ARMED · waiting for Pro Scalper signals.';actionStatus.style.color='#4ade80';return;}
    if(!window.confirm('FORCE START LIVE AUTO TRADING? It follows qualified Pro Scalper signals until STOP PROTECTION. Limits remain $1/order, $5 daily spend, $3 daily loss, one open position, $5 maximum exposure.'))return;
    forceStart.disabled=true;start.disabled=true;stop.disabled=true;
    actionStatus.textContent='VERIFYING KALSHI ACCOUNT · checking positions, risk limits and execution lock…';
    const postControl=async(action,extra={})=>{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
      const data=await response.json();
      if(!response.ok){const error=new Error(data.error||'HTTP '+response.status);error.code=data.error||'HTTP_'+response.status;error.detail=data.reason||null;throw error;}
      return data;
    };
    try{
      let data;
      try{
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }catch(firstError){
        const recoverable=['STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED','SETTLEMENT_MISMATCH','SETTLEMENT_REVENUE_MISMATCH'].includes(firstError.code);
        if(!recoverable)throw firstError;
        actionStatus.textContent='SAFE RECOVERY · checking Kalshi positions and resting orders before clearing stale bot history…';
        const flat=await postControl('force-flat-check');
        if(flat.verifiedFlat!==true)throw firstError;
        actionStatus.textContent='ACCOUNT VERIFIED FLAT · retrying FORCE START…';
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }
      actionStatus.textContent='🟢 LIVE AUTO TRADING ARMED · '+(data.status||'ARMED_WAITING')+' · stays on until STOP PROTECTION.';
      actionStatus.style.color='#4ade80';
    }catch(error){actionStatus.textContent='FORCE START FAILED · '+error.code+(error.detail?' · '+error.detail:'')+(error.message!==error.code?' · '+error.message:'');actionStatus.style.color='#fda4af';}
    await refreshProtectionButtons();
  }
  authenticate.addEventListener('click',authenticateKalshi);
  forceStart.addEventListener('click',forceStartAutoTrading);
  start.addEventListener('click',()=>protectionAction('protect-start'));
  stop.addEventListener('click',()=>protectionAction('protect-stop'));
  refreshProtectionButtons();setInterval(refreshProtectionButtons,60000);
  return panel;
}
function renderManualPositionPanel(){
 const panel=mountManualPositionPanel();if(!panel)return;
 repaintNetlifyBotTradeView();
 const status=$('btManualPositionStatus'),list=$('btManualPositionRows');
 const positions=readManualPositionsForPanel(),entries=Object.entries(positions).filter(([,p])=>p&&typeof p==='object');
 list.replaceChildren();
 const fresh=Number.isFinite(latestPositionQuoteAt)&&Date.now()-latestPositionQuoteAt>=0&&Date.now()-latestPositionQuoteAt<=15000;
 status.textContent=fresh?'● Kalshi quote feed updating · last batch '+Math.max(0,Math.floor((Date.now()-latestPositionQuoteAt)/1000))+'s ago':'⚠ Kalshi quote feed stale or unavailable · no current exit valuation';
 status.style.color=fresh?'#4ade80':'#fbbf24';
 let aggregatePnl=0,valuedPositions=0;
 if(!entries.length){const empty=document.createElement('p');empty.textContent='No local browser entries. Your actual Kalshi account positions are displayed above.';empty.style.fontSize='13px';list.append(empty);}
 for(const [asset,p] of entries){
  const card=document.createElement('article');card.style.cssText='padding:11px;margin:8px 0;border:1px solid #475569;border-radius:10px;background:#0b1220';
  const side=String(p.side||'').toLowerCase(),market=latestPositionQuotes.find(row=>row.asset===asset)?.market;
  const advice=positionAdvice(p,market,latestPositionQuoteAt,engineSignals.find(sig=>sig.asset===asset));
  const bid=market&&market.ticker===p.ticker?price(market,side==='up'?'yes_bid':'no_bid'):NaN;
  const bidFresh=fresh&&market?.ticker===p.ticker&&Number.isFinite(bid)&&bid>0;
  const entry=Number(p.entry),qty=Number(p.qty)||1,fees=Number(p.fees)||0;
  const estimated=bidFresh&&Number.isFinite(entry)?(bid-entry)*qty/100-fees:NaN;
  if(Number.isFinite(estimated)){aggregatePnl+=estimated;valuedPositions++;}
  const title=document.createElement('strong');title.textContent=asset+' · '+String(p.side||'').toUpperCase()+' · '+(p.ticker||'Contract not matched');title.style.cssText='display:block;font-size:14px';
  const pnl=document.createElement('div');pnl.style.cssText='margin:9px 0;padding:10px 12px;border:2px solid '+(Number.isFinite(estimated)?(estimated>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:12px;background:'+(Number.isFinite(estimated)?(estimated>=0?'#052e16':'#450a0a'):'#172033');
  const pnlLabel=document.createElement('span');pnlLabel.textContent='LIVE P&L';pnlLabel.style.cssText='display:block;font-size:11px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
  const pnlValue=document.createElement('strong');const pnlText=Number.isFinite(estimated)?((estimated>=0?'+':'−')+'$'+Math.abs(estimated).toFixed(2)):'—';pnlValue.textContent=pnlText;pnlValue.style.cssText='display:block;font-size:clamp(28px,5vw,40px);line-height:1.05;font-weight:1000;color:'+(Number.isFinite(estimated)?(estimated>=0?'#4ade80':'#fda4af'):'#cbd5e1');
  const pnlNote=document.createElement('small');pnlNote.textContent=bidFresh?'estimated at executable Kalshi bid · fees included':'waiting for fresh matching Kalshi bid';pnlNote.style.cssText='font-size:10px;color:#cbd5e1';
  pnl.append(pnlLabel,pnlValue,pnlNote);
  const quote=document.createElement('div');quote.style.cssText='margin-top:7px;font-size:13px;line-height:1.55';
  quote.textContent='ENTRY '+(Number.isFinite(entry)?entry.toFixed(1)+'¢':'—')+' · LIVE EXIT BID '+(bidFresh?bid.toFixed(1)+'¢':'STALE / NO MATCH')+' · QTY '+qty+' · quote age '+(bidFresh?Math.floor((Date.now()-latestPositionQuoteAt)/1000)+'s':'unverified');
  const decision=document.createElement('div');decision.style.cssText='margin-top:8px;padding:8px;border-radius:8px;font-weight:900;font-size:14px;background:#1e293b';
  const exitReady=bidFresh&&advice?.exit===true;decision.textContent=!bidFresh?'WAIT · LIVE BID NOT VERIFIED':advice?.action||'HOLD';decision.style.color=exitReady?'#fb7185':!bidFresh?'#fbbf24':'#a7f3d0';
  const explanation=document.createElement('small');explanation.style.cssText='display:block;margin-top:5px;font-size:11px;line-height:1.45;opacity:.9';
  explanation.textContent=exitReady?'EXIT SIGNAL · NOT EXECUTED BY THIS BROWSER TRACKER. '+(advice.reason||''):(advice?.reason||'Waiting for a fresh matching Kalshi bid.');
  card.append(title,pnl,quote,decision,explanation);list.append(card);
 }
 const total=document.createElement('div');total.style.cssText='margin:0 0 12px;padding:13px;border:2px solid '+(valuedPositions?(aggregatePnl>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:14px;background:'+(valuedPositions?(aggregatePnl>=0?'#052e16':'#450a0a'):'#172033');
 const totalLabel=document.createElement('div');totalLabel.textContent='TOTAL OPEN POSITION P&L';totalLabel.style.cssText='font-size:12px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
 const totalValue=document.createElement('strong');totalValue.textContent=valuedPositions?(aggregatePnl>=0?'+':'−')+'$'+Math.abs(aggregatePnl).toFixed(2):'—';totalValue.style.cssText='display:block;margin:3px 0;font-size:clamp(34px,6vw,48px);line-height:1.05;font-weight:1000;color:'+(valuedPositions?(aggregatePnl>=0?'#4ade80':'#fda4af'):'#cbd5e1');
 const totalNote=document.createElement('small');totalNote.textContent=valuedPositions?valuedPositions+' browser-tracked position(s) with fresh matching bids':'No browser-tracked position with a fresh matching bid';totalNote.style.cssText='font-size:10px;color:#cbd5e1';
 total.append(totalLabel,totalValue,totalNote);list.prepend(total);
 const history=readManualExitHistory();
 if(history.length){const heading=document.createElement('strong');heading.textContent='RECENT RECORDED EXITS';heading.style.cssText='display:block;margin:12px 0 5px;font-size:12px';list.append(heading);
  for(const item of history.slice(-5).reverse()){const row=document.createElement('small');row.style.cssText='display:block;padding:5px 0;border-top:1px solid #334155;font-size:11px';
   row.textContent=item.asset+' '+String(item.side).toUpperCase()+' · '+item.ticker+' · exit '+Number(item.exitCents).toFixed(1)+'¢ · '+(Number(item.pnl)>=0?'+':'−')+'$'+Math.abs(Number(item.pnl)).toFixed(2)+' · '+new Date(item.closedAt).toLocaleTimeString()+' · USER-REPORTED, NOT EXCHANGE-VERIFIED';list.append(row);}
 }
}
window.addEventListener('banktrades:premium-contracts',renderManualPositionPanel);
window.addEventListener('storage',event=>{if(event.key==='banktrades:manual-positions:v1'||event.key===manualExitHistoryKey)renderManualPositionPanel();});
document.addEventListener('DOMContentLoaded',renderManualPositionPanel);
setInterval(()=>{if(!document.hidden)renderManualPositionPanel()},1000);
})()
+(data.limits.entryAmountCents/100).toFixed(2)+' per trade. Existing daily and exposure limits remain active.';
    }catch(error){if(note)note.textContent='SAVE FAILED · '+error.message;}
    finally{button.disabled=false;}
  }
  async function forceStartAutoTrading(){
    if(liveTraderEnabled){actionStatus.textContent='LIVE AUTO TRADING IS ALREADY ARMED · waiting for Pro Scalper signals.';actionStatus.style.color='#4ade80';return;}
    const amount=Number($('btLiveEntryAmount')?.value);
    if(!Number.isFinite(amount)||amount<0.01||amount>100){actionStatus.textContent='ENTER A VALID PER-TRADE AMOUNT ($0.01–$100) AND SAVE IT FIRST.';actionStatus.style.color='#fbbf24';return;}
    if(!window.confirm('START LIVE AUTO TRADING? It follows qualified Pro Scalper signals. Per-trade amount: 
    forceStart.disabled=true;start.disabled=true;stop.disabled=true;
    actionStatus.textContent='VERIFYING KALSHI ACCOUNT · checking positions, risk limits and execution lock…';
    const postControl=async(action,extra={})=>{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
      const data=await response.json();
      if(!response.ok){const error=new Error(data.error||'HTTP '+response.status);error.code=data.error||'HTTP_'+response.status;error.detail=data.reason||null;throw error;}
      return data;
    };
    try{
      let data;
      try{
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }catch(firstError){
        const recoverable=['STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED','SETTLEMENT_MISMATCH','SETTLEMENT_REVENUE_MISMATCH'].includes(firstError.code);
        if(!recoverable)throw firstError;
        actionStatus.textContent='SAFE RECOVERY · checking Kalshi positions and resting orders before clearing stale bot history…';
        const flat=await postControl('force-flat-check');
        if(flat.verifiedFlat!==true)throw firstError;
        actionStatus.textContent='ACCOUNT VERIFIED FLAT · retrying FORCE START…';
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }
      actionStatus.textContent='🟢 LIVE AUTO TRADING ARMED · '+(data.status||'ARMED_WAITING')+' · stays on until STOP PROTECTION.';
      actionStatus.style.color='#4ade80';
    }catch(error){actionStatus.textContent='FORCE START FAILED · '+error.code+(error.detail?' · '+error.detail:'')+(error.message!==error.code?' · '+error.message:'');actionStatus.style.color='#fda4af';}
    await refreshProtectionButtons();
  }
  authenticate.addEventListener('click',authenticateKalshi);
  forceStart.addEventListener('click',forceStartAutoTrading);
  start.addEventListener('click',()=>protectionAction('protect-start'));
  stop.addEventListener('click',()=>protectionAction('protect-stop'));
  refreshProtectionButtons();setInterval(refreshProtectionButtons,60000);
  return panel;
}
function renderManualPositionPanel(){
 const panel=mountManualPositionPanel();if(!panel)return;
 repaintNetlifyBotTradeView();
 const status=$('btManualPositionStatus'),list=$('btManualPositionRows');
 const positions=readManualPositionsForPanel(),entries=Object.entries(positions).filter(([,p])=>p&&typeof p==='object');
 list.replaceChildren();
 const fresh=Number.isFinite(latestPositionQuoteAt)&&Date.now()-latestPositionQuoteAt>=0&&Date.now()-latestPositionQuoteAt<=15000;
 status.textContent=fresh?'● Kalshi quote feed updating · last batch '+Math.max(0,Math.floor((Date.now()-latestPositionQuoteAt)/1000))+'s ago':'⚠ Kalshi quote feed stale or unavailable · no current exit valuation';
 status.style.color=fresh?'#4ade80':'#fbbf24';
 let aggregatePnl=0,valuedPositions=0;
 if(!entries.length){const empty=document.createElement('p');empty.textContent='No local browser entries. Your actual Kalshi account positions are displayed above.';empty.style.fontSize='13px';list.append(empty);}
 for(const [asset,p] of entries){
  const card=document.createElement('article');card.style.cssText='padding:11px;margin:8px 0;border:1px solid #475569;border-radius:10px;background:#0b1220';
  const side=String(p.side||'').toLowerCase(),market=latestPositionQuotes.find(row=>row.asset===asset)?.market;
  const advice=positionAdvice(p,market,latestPositionQuoteAt,engineSignals.find(sig=>sig.asset===asset));
  const bid=market&&market.ticker===p.ticker?price(market,side==='up'?'yes_bid':'no_bid'):NaN;
  const bidFresh=fresh&&market?.ticker===p.ticker&&Number.isFinite(bid)&&bid>0;
  const entry=Number(p.entry),qty=Number(p.qty)||1,fees=Number(p.fees)||0;
  const estimated=bidFresh&&Number.isFinite(entry)?(bid-entry)*qty/100-fees:NaN;
  if(Number.isFinite(estimated)){aggregatePnl+=estimated;valuedPositions++;}
  const title=document.createElement('strong');title.textContent=asset+' · '+String(p.side||'').toUpperCase()+' · '+(p.ticker||'Contract not matched');title.style.cssText='display:block;font-size:14px';
  const pnl=document.createElement('div');pnl.style.cssText='margin:9px 0;padding:10px 12px;border:2px solid '+(Number.isFinite(estimated)?(estimated>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:12px;background:'+(Number.isFinite(estimated)?(estimated>=0?'#052e16':'#450a0a'):'#172033');
  const pnlLabel=document.createElement('span');pnlLabel.textContent='LIVE P&L';pnlLabel.style.cssText='display:block;font-size:11px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
  const pnlValue=document.createElement('strong');const pnlText=Number.isFinite(estimated)?((estimated>=0?'+':'−')+'$'+Math.abs(estimated).toFixed(2)):'—';pnlValue.textContent=pnlText;pnlValue.style.cssText='display:block;font-size:clamp(28px,5vw,40px);line-height:1.05;font-weight:1000;color:'+(Number.isFinite(estimated)?(estimated>=0?'#4ade80':'#fda4af'):'#cbd5e1');
  const pnlNote=document.createElement('small');pnlNote.textContent=bidFresh?'estimated at executable Kalshi bid · fees included':'waiting for fresh matching Kalshi bid';pnlNote.style.cssText='font-size:10px;color:#cbd5e1';
  pnl.append(pnlLabel,pnlValue,pnlNote);
  const quote=document.createElement('div');quote.style.cssText='margin-top:7px;font-size:13px;line-height:1.55';
  quote.textContent='ENTRY '+(Number.isFinite(entry)?entry.toFixed(1)+'¢':'—')+' · LIVE EXIT BID '+(bidFresh?bid.toFixed(1)+'¢':'STALE / NO MATCH')+' · QTY '+qty+' · quote age '+(bidFresh?Math.floor((Date.now()-latestPositionQuoteAt)/1000)+'s':'unverified');
  const decision=document.createElement('div');decision.style.cssText='margin-top:8px;padding:8px;border-radius:8px;font-weight:900;font-size:14px;background:#1e293b';
  const exitReady=bidFresh&&advice?.exit===true;decision.textContent=!bidFresh?'WAIT · LIVE BID NOT VERIFIED':advice?.action||'HOLD';decision.style.color=exitReady?'#fb7185':!bidFresh?'#fbbf24':'#a7f3d0';
  const explanation=document.createElement('small');explanation.style.cssText='display:block;margin-top:5px;font-size:11px;line-height:1.45;opacity:.9';
  explanation.textContent=exitReady?'EXIT SIGNAL · NOT EXECUTED BY THIS BROWSER TRACKER. '+(advice.reason||''):(advice?.reason||'Waiting for a fresh matching Kalshi bid.');
  card.append(title,pnl,quote,decision,explanation);list.append(card);
 }
 const total=document.createElement('div');total.style.cssText='margin:0 0 12px;padding:13px;border:2px solid '+(valuedPositions?(aggregatePnl>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:14px;background:'+(valuedPositions?(aggregatePnl>=0?'#052e16':'#450a0a'):'#172033');
 const totalLabel=document.createElement('div');totalLabel.textContent='TOTAL OPEN POSITION P&L';totalLabel.style.cssText='font-size:12px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
 const totalValue=document.createElement('strong');totalValue.textContent=valuedPositions?(aggregatePnl>=0?'+':'−')+'$'+Math.abs(aggregatePnl).toFixed(2):'—';totalValue.style.cssText='display:block;margin:3px 0;font-size:clamp(34px,6vw,48px);line-height:1.05;font-weight:1000;color:'+(valuedPositions?(aggregatePnl>=0?'#4ade80':'#fda4af'):'#cbd5e1');
 const totalNote=document.createElement('small');totalNote.textContent=valuedPositions?valuedPositions+' browser-tracked position(s) with fresh matching bids':'No browser-tracked position with a fresh matching bid';totalNote.style.cssText='font-size:10px;color:#cbd5e1';
 total.append(totalLabel,totalValue,totalNote);list.prepend(total);
 const history=readManualExitHistory();
 if(history.length){const heading=document.createElement('strong');heading.textContent='RECENT RECORDED EXITS';heading.style.cssText='display:block;margin:12px 0 5px;font-size:12px';list.append(heading);
  for(const item of history.slice(-5).reverse()){const row=document.createElement('small');row.style.cssText='display:block;padding:5px 0;border-top:1px solid #334155;font-size:11px';
   row.textContent=item.asset+' '+String(item.side).toUpperCase()+' · '+item.ticker+' · exit '+Number(item.exitCents).toFixed(1)+'¢ · '+(Number(item.pnl)>=0?'+':'−')+'$'+Math.abs(Number(item.pnl)).toFixed(2)+' · '+new Date(item.closedAt).toLocaleTimeString()+' · USER-REPORTED, NOT EXCHANGE-VERIFIED';list.append(row);}
 }
}
window.addEventListener('banktrades:premium-contracts',renderManualPositionPanel);
window.addEventListener('storage',event=>{if(event.key==='banktrades:manual-positions:v1'||event.key===manualExitHistoryKey)renderManualPositionPanel();});
document.addEventListener('DOMContentLoaded',renderManualPositionPanel);
setInterval(()=>{if(!document.hidden)renderManualPositionPanel()},1000);
})()
+(savedCents/100).toFixed(2)+' · daily spend, loss and exposure limits still apply.';
      const fullLive=live.enabled===true,protectionOnly=d.enabled===true&&d.protectionOnly===true;
      liveTraderEnabled=fullLive;
      forceStart.disabled=false;start.disabled=false;stop.disabled=!fullLive&&!protectionOnly&&!d.busy;
      liveState.textContent=fullLive?'● LIVE · AUTO TRADING ARMED':protectionOnly?'● EXIT-ONLY PROTECTION ARMED':'● AUTO TRADING NOT ARMED';
      liveState.style.borderColor=fullLive||protectionOnly?'#22c55e':'#f59e0b';liveState.style.background=fullLive||protectionOnly?'#14532d':'#78350f';liveState.style.animation=fullLive?'bt-live-pulse 1.1s ease-in-out infinite':'none';
      forceStart.textContent=fullLive?'⚡ AUTO TRADING ARMED':'⚡ FORCE START AUTO TRADING';
      forceStart.style.opacity=fullLive?'.85':'1';
      actionStatus.textContent=fullLive
        ?'🟢 LIVE · NETLIFY AUTO TRADER ARMED · '+(live.heartbeat?.status||'WAITING FOR SIGNAL').replaceAll('_',' ')
        :live.schedulerHeartbeat?.status==='FAILED'?'NETLIFY SCHEDULER ERROR · '+String(live.schedulerHeartbeat.reason||'UNKNOWN').replaceAll('_',' ')
        :protectionOnly?'EXIT-ONLY PROTECTION IS ARMED · use yellow FORCE START AUTO TRADING to enable Pro Scalper entries.':'Yellow FORCE START AUTO TRADING arms Pro Scalper. Green START PROTECTION only protects existing positions.';
      actionStatus.style.color=fullLive||protectionOnly?'#4ade80':'#cbd5e1';
      accountList.replaceChildren();
      if(d.manualPositionsError){
        const err=document.createElement('small');err.textContent='Kalshi position read unavailable: '+d.manualPositionsError;err.style.color='#fbbf24';accountList.append(err);
      }else if(!Array.isArray(d.manualPositions)||!d.manualPositions.length){
        const empty=document.createElement('small');empty.textContent='No open Kalshi positions detected. Live auto trading can still be armed; the account will be checked again automatically.';empty.style.cssText='display:block;padding:9px;border:1px solid #334155;border-radius:9px;color:#cbd5e1';accountList.append(empty);
      }else{
        let totalCents=0,valued=0,totalQty=0;
        for(const p of d.manualPositions){
          const side=String(p.side||'').toLowerCase(),bid=Number(p.bidCents),qty=Number(p.qty)||0,pnl=Number(p.estimatedPnlCents);
          const fresh=Number.isFinite(p.quoteAt)&&Date.now()-p.quoteAt>=0&&Date.now()-p.quoteAt<=15000&&Number.isFinite(bid)&&bid>0;
          const card=document.createElement('div');card.style.cssText='margin:8px 0;padding:10px;border:1px solid #475569;border-radius:10px;background:#0b1220';
          const name=document.createElement('strong');name.textContent=p.ticker+' · '+side.toUpperCase();
          const value=document.createElement('strong');value.textContent=fresh&&Number.isFinite(pnl)?(pnl>=0?'+':'−')+'$'+(Math.abs(pnl)/100).toFixed(2):'WAITING FOR FRESH BID';value.style.cssText='display:block;font-size:22px;color:'+(pnl>=0?'#4ade80':'#fda4af');
          const detail=document.createElement('small');detail.textContent='ENTRY '+(Number.isFinite(Number(p.entryCents))?Number(p.entryCents).toFixed(1)+'¢':'—')+' · LIVE BID '+(fresh?bid.toFixed(1)+'¢':'—')+' · '+qty+' contracts';
          card.append(name,value,detail);accountList.append(card);
          if(fresh&&Number.isFinite(pnl)){totalCents+=pnl;valued++;}totalQty+=qty;
        }
        const total=document.createElement('p');total.textContent='TOTAL OPEN P&L '+(valued?(totalCents>=0?'+':'−')+'$'+(Math.abs(totalCents)/100).toFixed(2):'WAITING FOR LIVE BIDS')+' · '+totalQty+' contracts';accountList.append(total);
      }
    }catch(error){
      // A failed status read must not permanently disable START. The POST
      // endpoint performs its own owner, snapshot, risk and lock validation.
      forceStart.disabled=false;start.disabled=false;stop.disabled=true;liveState.textContent='● AUTO TRADING STATUS UNAVAILABLE';liveState.style.borderColor='#f59e0b';liveState.style.background='#78350f';
      actionStatus.textContent='STATUS UNAVAILABLE · '+error.message+' · Yellow FORCE START remains available; Netlify will validate the account before arming.';
      actionStatus.style.color='#fbbf24';
    }
  }
  async function protectionAction(action){
    const isStart=action==='protect-start',stopLive=action==='protect-stop'&&liveTraderEnabled;
    if((stop.disabled&&action==='protect-stop'&&!stopLive))return;
    if(isStart&&!window.confirm('START EXIT-ONLY PROTECTION? This manages verified existing positions; it does not open new trades.'))return;
    if(stopLive&&!window.confirm('STOP LIVE AUTO TRADING? New entries stop. Existing Kalshi positions are not automatically liquidated.'))return;
    if(!isStart&&!stopLive&&!window.confirm('STOP EXIT PROTECTION? Existing positions are not automatically liquidated.'))return;
    start.disabled=true;stop.disabled=true;
    actionStatus.textContent=isStart?'Starting exit-only position protection…':'Stopping live execution…';
    try{
      const endpoint=stopLive?'/.netlify/functions/netlify-auto-trader-control':'/.netlify/functions/kalshi-live-control';
      const serverAction=stopLive?'stop':action;
      const confirmation=isStart?'START_POSITION_PROTECTION':undefined;
      const response=await fetch(endpoint,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:serverAction,confirmation})});
      const data=await response.json();
      if(!response.ok)throw Error((data.error||'HTTP '+response.status)+(data.reason?' · '+data.reason:''));
      actionStatus.textContent=isStart?'🟢 EXIT-ONLY PROTECTION STARTED. Auto entries remain off.':'Live execution stopped. Existing positions were not liquidated.';
      actionStatus.style.color=isStart||stopLive?'#4ade80':'#fbbf24';
      await refreshProtectionButtons();
    }catch(error){actionStatus.textContent='ACTION FAILED: '+error.message;actionStatus.style.color='#fda4af';await refreshProtectionButtons();}
  }
  async function authenticateKalshi(){
    authenticate.disabled=true;
    actionStatus.textContent='CHECKING SAVED KALSHI CREDENTIALS · read-only authentication…';
    actionStatus.style.color='#bfdbfe';
    try{
      const statusResponse=await fetch('/.netlify/functions/kalshi-credentials',{credentials:'same-origin',cache:'no-store'});
      const status=await statusResponse.json();
      if(!statusResponse.ok)throw Error(status.error||'CREDENTIAL_STATUS_HTTP_'+statusResponse.status);
      if(!status.credentialsStored){
        throw Error(status.reason||'NO_ENCRYPTED_KALSHI_CREDENTIALS_SAVED · connect a newly generated Kalshi API key first.');
      }
      if(status.connected===true){
        actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
        actionStatus.style.color='#4ade80';
        return;
      }
      const response=await fetch('/.netlify/functions/kalshi-credentials',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'authenticate'})});
      const data=await response.json();
      if(!response.ok)throw Error(data.error||'KALSHI_AUTHENTICATION_FAILED');
      actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
      actionStatus.style.color='#4ade80';
    }catch(error){
      actionStatus.textContent='KALSHI AUTHENTICATION FAILED · '+error.message;
      actionStatus.style.color='#fda4af';
    }finally{authenticate.disabled=false;}
  }
  async function forceStartAutoTrading(){
    if(liveTraderEnabled){actionStatus.textContent='LIVE AUTO TRADING IS ALREADY ARMED · waiting for Pro Scalper signals.';actionStatus.style.color='#4ade80';return;}
    if(!window.confirm('FORCE START LIVE AUTO TRADING? It follows qualified Pro Scalper signals until STOP PROTECTION. Limits remain $1/order, $5 daily spend, $3 daily loss, one open position, $5 maximum exposure.'))return;
    forceStart.disabled=true;start.disabled=true;stop.disabled=true;
    actionStatus.textContent='VERIFYING KALSHI ACCOUNT · checking positions, risk limits and execution lock…';
    const postControl=async(action,extra={})=>{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
      const data=await response.json();
      if(!response.ok){const error=new Error(data.error||'HTTP '+response.status);error.code=data.error||'HTTP_'+response.status;error.detail=data.reason||null;throw error;}
      return data;
    };
    try{
      let data;
      try{
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }catch(firstError){
        const recoverable=['STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED','SETTLEMENT_MISMATCH','SETTLEMENT_REVENUE_MISMATCH'].includes(firstError.code);
        if(!recoverable)throw firstError;
        actionStatus.textContent='SAFE RECOVERY · checking Kalshi positions and resting orders before clearing stale bot history…';
        const flat=await postControl('force-flat-check');
        if(flat.verifiedFlat!==true)throw firstError;
        actionStatus.textContent='ACCOUNT VERIFIED FLAT · retrying FORCE START…';
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }
      actionStatus.textContent='🟢 LIVE AUTO TRADING ARMED · '+(data.status||'ARMED_WAITING')+' · stays on until STOP PROTECTION.';
      actionStatus.style.color='#4ade80';
    }catch(error){actionStatus.textContent='FORCE START FAILED · '+error.code+(error.detail?' · '+error.detail:'')+(error.message!==error.code?' · '+error.message:'');actionStatus.style.color='#fda4af';}
    await refreshProtectionButtons();
  }
  authenticate.addEventListener('click',authenticateKalshi);
  forceStart.addEventListener('click',forceStartAutoTrading);
  start.addEventListener('click',()=>protectionAction('protect-start'));
  stop.addEventListener('click',()=>protectionAction('protect-stop'));
  refreshProtectionButtons();setInterval(refreshProtectionButtons,60000);
  return panel;
}
function renderManualPositionPanel(){
 const panel=mountManualPositionPanel();if(!panel)return;
 repaintNetlifyBotTradeView();
 const status=$('btManualPositionStatus'),list=$('btManualPositionRows');
 const positions=readManualPositionsForPanel(),entries=Object.entries(positions).filter(([,p])=>p&&typeof p==='object');
 list.replaceChildren();
 const fresh=Number.isFinite(latestPositionQuoteAt)&&Date.now()-latestPositionQuoteAt>=0&&Date.now()-latestPositionQuoteAt<=15000;
 status.textContent=fresh?'● Kalshi quote feed updating · last batch '+Math.max(0,Math.floor((Date.now()-latestPositionQuoteAt)/1000))+'s ago':'⚠ Kalshi quote feed stale or unavailable · no current exit valuation';
 status.style.color=fresh?'#4ade80':'#fbbf24';
 let aggregatePnl=0,valuedPositions=0;
 if(!entries.length){const empty=document.createElement('p');empty.textContent='No local browser entries. Your actual Kalshi account positions are displayed above.';empty.style.fontSize='13px';list.append(empty);}
 for(const [asset,p] of entries){
  const card=document.createElement('article');card.style.cssText='padding:11px;margin:8px 0;border:1px solid #475569;border-radius:10px;background:#0b1220';
  const side=String(p.side||'').toLowerCase(),market=latestPositionQuotes.find(row=>row.asset===asset)?.market;
  const advice=positionAdvice(p,market,latestPositionQuoteAt,engineSignals.find(sig=>sig.asset===asset));
  const bid=market&&market.ticker===p.ticker?price(market,side==='up'?'yes_bid':'no_bid'):NaN;
  const bidFresh=fresh&&market?.ticker===p.ticker&&Number.isFinite(bid)&&bid>0;
  const entry=Number(p.entry),qty=Number(p.qty)||1,fees=Number(p.fees)||0;
  const estimated=bidFresh&&Number.isFinite(entry)?(bid-entry)*qty/100-fees:NaN;
  if(Number.isFinite(estimated)){aggregatePnl+=estimated;valuedPositions++;}
  const title=document.createElement('strong');title.textContent=asset+' · '+String(p.side||'').toUpperCase()+' · '+(p.ticker||'Contract not matched');title.style.cssText='display:block;font-size:14px';
  const pnl=document.createElement('div');pnl.style.cssText='margin:9px 0;padding:10px 12px;border:2px solid '+(Number.isFinite(estimated)?(estimated>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:12px;background:'+(Number.isFinite(estimated)?(estimated>=0?'#052e16':'#450a0a'):'#172033');
  const pnlLabel=document.createElement('span');pnlLabel.textContent='LIVE P&L';pnlLabel.style.cssText='display:block;font-size:11px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
  const pnlValue=document.createElement('strong');const pnlText=Number.isFinite(estimated)?((estimated>=0?'+':'−')+'$'+Math.abs(estimated).toFixed(2)):'—';pnlValue.textContent=pnlText;pnlValue.style.cssText='display:block;font-size:clamp(28px,5vw,40px);line-height:1.05;font-weight:1000;color:'+(Number.isFinite(estimated)?(estimated>=0?'#4ade80':'#fda4af'):'#cbd5e1');
  const pnlNote=document.createElement('small');pnlNote.textContent=bidFresh?'estimated at executable Kalshi bid · fees included':'waiting for fresh matching Kalshi bid';pnlNote.style.cssText='font-size:10px;color:#cbd5e1';
  pnl.append(pnlLabel,pnlValue,pnlNote);
  const quote=document.createElement('div');quote.style.cssText='margin-top:7px;font-size:13px;line-height:1.55';
  quote.textContent='ENTRY '+(Number.isFinite(entry)?entry.toFixed(1)+'¢':'—')+' · LIVE EXIT BID '+(bidFresh?bid.toFixed(1)+'¢':'STALE / NO MATCH')+' · QTY '+qty+' · quote age '+(bidFresh?Math.floor((Date.now()-latestPositionQuoteAt)/1000)+'s':'unverified');
  const decision=document.createElement('div');decision.style.cssText='margin-top:8px;padding:8px;border-radius:8px;font-weight:900;font-size:14px;background:#1e293b';
  const exitReady=bidFresh&&advice?.exit===true;decision.textContent=!bidFresh?'WAIT · LIVE BID NOT VERIFIED':advice?.action||'HOLD';decision.style.color=exitReady?'#fb7185':!bidFresh?'#fbbf24':'#a7f3d0';
  const explanation=document.createElement('small');explanation.style.cssText='display:block;margin-top:5px;font-size:11px;line-height:1.45;opacity:.9';
  explanation.textContent=exitReady?'EXIT SIGNAL · NOT EXECUTED BY THIS BROWSER TRACKER. '+(advice.reason||''):(advice?.reason||'Waiting for a fresh matching Kalshi bid.');
  card.append(title,pnl,quote,decision,explanation);list.append(card);
 }
 const total=document.createElement('div');total.style.cssText='margin:0 0 12px;padding:13px;border:2px solid '+(valuedPositions?(aggregatePnl>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:14px;background:'+(valuedPositions?(aggregatePnl>=0?'#052e16':'#450a0a'):'#172033');
 const totalLabel=document.createElement('div');totalLabel.textContent='TOTAL OPEN POSITION P&L';totalLabel.style.cssText='font-size:12px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
 const totalValue=document.createElement('strong');totalValue.textContent=valuedPositions?(aggregatePnl>=0?'+':'−')+'$'+Math.abs(aggregatePnl).toFixed(2):'—';totalValue.style.cssText='display:block;margin:3px 0;font-size:clamp(34px,6vw,48px);line-height:1.05;font-weight:1000;color:'+(valuedPositions?(aggregatePnl>=0?'#4ade80':'#fda4af'):'#cbd5e1');
 const totalNote=document.createElement('small');totalNote.textContent=valuedPositions?valuedPositions+' browser-tracked position(s) with fresh matching bids':'No browser-tracked position with a fresh matching bid';totalNote.style.cssText='font-size:10px;color:#cbd5e1';
 total.append(totalLabel,totalValue,totalNote);list.prepend(total);
 const history=readManualExitHistory();
 if(history.length){const heading=document.createElement('strong');heading.textContent='RECENT RECORDED EXITS';heading.style.cssText='display:block;margin:12px 0 5px;font-size:12px';list.append(heading);
  for(const item of history.slice(-5).reverse()){const row=document.createElement('small');row.style.cssText='display:block;padding:5px 0;border-top:1px solid #334155;font-size:11px';
   row.textContent=item.asset+' '+String(item.side).toUpperCase()+' · '+item.ticker+' · exit '+Number(item.exitCents).toFixed(1)+'¢ · '+(Number(item.pnl)>=0?'+':'−')+'$'+Math.abs(Number(item.pnl)).toFixed(2)+' · '+new Date(item.closedAt).toLocaleTimeString()+' · USER-REPORTED, NOT EXCHANGE-VERIFIED';list.append(row);}
 }
}
window.addEventListener('banktrades:premium-contracts',renderManualPositionPanel);
window.addEventListener('storage',event=>{if(event.key==='banktrades:manual-positions:v1'||event.key===manualExitHistoryKey)renderManualPositionPanel();});
document.addEventListener('DOMContentLoaded',renderManualPositionPanel);
setInterval(()=>{if(!document.hidden)renderManualPositionPanel()},1000);
})()
+amount.toFixed(2)+'. Daily spend, loss, exposure and exchange checks remain active.'))return;
    forceStart.disabled=true;start.disabled=true;stop.disabled=true;
    actionStatus.textContent='VERIFYING KALSHI ACCOUNT · checking positions, risk limits and execution lock…';
    const postControl=async(action,extra={})=>{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
      const data=await response.json();
      if(!response.ok){const error=new Error(data.error||'HTTP '+response.status);error.code=data.error||'HTTP_'+response.status;error.detail=data.reason||null;throw error;}
      return data;
    };
    try{
      let data;
      try{
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }catch(firstError){
        const recoverable=['STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED','SETTLEMENT_MISMATCH','SETTLEMENT_REVENUE_MISMATCH'].includes(firstError.code);
        if(!recoverable)throw firstError;
        actionStatus.textContent='SAFE RECOVERY · checking Kalshi positions and resting orders before clearing stale bot history…';
        const flat=await postControl('force-flat-check');
        if(flat.verifiedFlat!==true)throw firstError;
        actionStatus.textContent='ACCOUNT VERIFIED FLAT · retrying FORCE START…';
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }
      actionStatus.textContent='🟢 LIVE AUTO TRADING ARMED · '+(data.status||'ARMED_WAITING')+' · stays on until STOP PROTECTION.';
      actionStatus.style.color='#4ade80';
    }catch(error){actionStatus.textContent='FORCE START FAILED · '+error.code+(error.detail?' · '+error.detail:'')+(error.message!==error.code?' · '+error.message:'');actionStatus.style.color='#fda4af';}
    await refreshProtectionButtons();
  }
  authenticate.addEventListener('click',authenticateKalshi);
  forceStart.addEventListener('click',forceStartAutoTrading);
  start.addEventListener('click',()=>protectionAction('protect-start'));
  stop.addEventListener('click',()=>protectionAction('protect-stop'));
  refreshProtectionButtons();setInterval(refreshProtectionButtons,60000);
  return panel;
}
function renderManualPositionPanel(){
 const panel=mountManualPositionPanel();if(!panel)return;
 repaintNetlifyBotTradeView();
 const status=$('btManualPositionStatus'),list=$('btManualPositionRows');
 const positions=readManualPositionsForPanel(),entries=Object.entries(positions).filter(([,p])=>p&&typeof p==='object');
 list.replaceChildren();
 const fresh=Number.isFinite(latestPositionQuoteAt)&&Date.now()-latestPositionQuoteAt>=0&&Date.now()-latestPositionQuoteAt<=15000;
 status.textContent=fresh?'● Kalshi quote feed updating · last batch '+Math.max(0,Math.floor((Date.now()-latestPositionQuoteAt)/1000))+'s ago':'⚠ Kalshi quote feed stale or unavailable · no current exit valuation';
 status.style.color=fresh?'#4ade80':'#fbbf24';
 let aggregatePnl=0,valuedPositions=0;
 if(!entries.length){const empty=document.createElement('p');empty.textContent='No local browser entries. Your actual Kalshi account positions are displayed above.';empty.style.fontSize='13px';list.append(empty);}
 for(const [asset,p] of entries){
  const card=document.createElement('article');card.style.cssText='padding:11px;margin:8px 0;border:1px solid #475569;border-radius:10px;background:#0b1220';
  const side=String(p.side||'').toLowerCase(),market=latestPositionQuotes.find(row=>row.asset===asset)?.market;
  const advice=positionAdvice(p,market,latestPositionQuoteAt,engineSignals.find(sig=>sig.asset===asset));
  const bid=market&&market.ticker===p.ticker?price(market,side==='up'?'yes_bid':'no_bid'):NaN;
  const bidFresh=fresh&&market?.ticker===p.ticker&&Number.isFinite(bid)&&bid>0;
  const entry=Number(p.entry),qty=Number(p.qty)||1,fees=Number(p.fees)||0;
  const estimated=bidFresh&&Number.isFinite(entry)?(bid-entry)*qty/100-fees:NaN;
  if(Number.isFinite(estimated)){aggregatePnl+=estimated;valuedPositions++;}
  const title=document.createElement('strong');title.textContent=asset+' · '+String(p.side||'').toUpperCase()+' · '+(p.ticker||'Contract not matched');title.style.cssText='display:block;font-size:14px';
  const pnl=document.createElement('div');pnl.style.cssText='margin:9px 0;padding:10px 12px;border:2px solid '+(Number.isFinite(estimated)?(estimated>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:12px;background:'+(Number.isFinite(estimated)?(estimated>=0?'#052e16':'#450a0a'):'#172033');
  const pnlLabel=document.createElement('span');pnlLabel.textContent='LIVE P&L';pnlLabel.style.cssText='display:block;font-size:11px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
  const pnlValue=document.createElement('strong');const pnlText=Number.isFinite(estimated)?((estimated>=0?'+':'−')+'$'+Math.abs(estimated).toFixed(2)):'—';pnlValue.textContent=pnlText;pnlValue.style.cssText='display:block;font-size:clamp(28px,5vw,40px);line-height:1.05;font-weight:1000;color:'+(Number.isFinite(estimated)?(estimated>=0?'#4ade80':'#fda4af'):'#cbd5e1');
  const pnlNote=document.createElement('small');pnlNote.textContent=bidFresh?'estimated at executable Kalshi bid · fees included':'waiting for fresh matching Kalshi bid';pnlNote.style.cssText='font-size:10px;color:#cbd5e1';
  pnl.append(pnlLabel,pnlValue,pnlNote);
  const quote=document.createElement('div');quote.style.cssText='margin-top:7px;font-size:13px;line-height:1.55';
  quote.textContent='ENTRY '+(Number.isFinite(entry)?entry.toFixed(1)+'¢':'—')+' · LIVE EXIT BID '+(bidFresh?bid.toFixed(1)+'¢':'STALE / NO MATCH')+' · QTY '+qty+' · quote age '+(bidFresh?Math.floor((Date.now()-latestPositionQuoteAt)/1000)+'s':'unverified');
  const decision=document.createElement('div');decision.style.cssText='margin-top:8px;padding:8px;border-radius:8px;font-weight:900;font-size:14px;background:#1e293b';
  const exitReady=bidFresh&&advice?.exit===true;decision.textContent=!bidFresh?'WAIT · LIVE BID NOT VERIFIED':advice?.action||'HOLD';decision.style.color=exitReady?'#fb7185':!bidFresh?'#fbbf24':'#a7f3d0';
  const explanation=document.createElement('small');explanation.style.cssText='display:block;margin-top:5px;font-size:11px;line-height:1.45;opacity:.9';
  explanation.textContent=exitReady?'EXIT SIGNAL · NOT EXECUTED BY THIS BROWSER TRACKER. '+(advice.reason||''):(advice?.reason||'Waiting for a fresh matching Kalshi bid.');
  card.append(title,pnl,quote,decision,explanation);list.append(card);
 }
 const total=document.createElement('div');total.style.cssText='margin:0 0 12px;padding:13px;border:2px solid '+(valuedPositions?(aggregatePnl>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:14px;background:'+(valuedPositions?(aggregatePnl>=0?'#052e16':'#450a0a'):'#172033');
 const totalLabel=document.createElement('div');totalLabel.textContent='TOTAL OPEN POSITION P&L';totalLabel.style.cssText='font-size:12px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
 const totalValue=document.createElement('strong');totalValue.textContent=valuedPositions?(aggregatePnl>=0?'+':'−')+'$'+Math.abs(aggregatePnl).toFixed(2):'—';totalValue.style.cssText='display:block;margin:3px 0;font-size:clamp(34px,6vw,48px);line-height:1.05;font-weight:1000;color:'+(valuedPositions?(aggregatePnl>=0?'#4ade80':'#fda4af'):'#cbd5e1');
 const totalNote=document.createElement('small');totalNote.textContent=valuedPositions?valuedPositions+' browser-tracked position(s) with fresh matching bids':'No browser-tracked position with a fresh matching bid';totalNote.style.cssText='font-size:10px;color:#cbd5e1';
 total.append(totalLabel,totalValue,totalNote);list.prepend(total);
 const history=readManualExitHistory();
 if(history.length){const heading=document.createElement('strong');heading.textContent='RECENT RECORDED EXITS';heading.style.cssText='display:block;margin:12px 0 5px;font-size:12px';list.append(heading);
  for(const item of history.slice(-5).reverse()){const row=document.createElement('small');row.style.cssText='display:block;padding:5px 0;border-top:1px solid #334155;font-size:11px';
   row.textContent=item.asset+' '+String(item.side).toUpperCase()+' · '+item.ticker+' · exit '+Number(item.exitCents).toFixed(1)+'¢ · '+(Number(item.pnl)>=0?'+':'−')+'$'+Math.abs(Number(item.pnl)).toFixed(2)+' · '+new Date(item.closedAt).toLocaleTimeString()+' · USER-REPORTED, NOT EXCHANGE-VERIFIED';list.append(row);}
 }
}
window.addEventListener('banktrades:premium-contracts',renderManualPositionPanel);
window.addEventListener('storage',event=>{if(event.key==='banktrades:manual-positions:v1'||event.key===manualExitHistoryKey)renderManualPositionPanel();});
document.addEventListener('DOMContentLoaded',renderManualPositionPanel);
setInterval(()=>{if(!document.hidden)renderManualPositionPanel()},1000);
})()
+(savedCents/100).toFixed(2)+' · daily spend, loss and exposure limits still apply.';
      const fullLive=live.enabled===true,protectionOnly=d.enabled===true&&d.protectionOnly===true;
      liveTraderEnabled=fullLive;
      forceStart.disabled=false;start.disabled=false;stop.disabled=!fullLive&&!protectionOnly&&!d.busy;
      liveState.textContent=fullLive?'● LIVE · AUTO TRADING ARMED':protectionOnly?'● EXIT-ONLY PROTECTION ARMED':'● AUTO TRADING NOT ARMED';
      liveState.style.borderColor=fullLive||protectionOnly?'#22c55e':'#f59e0b';liveState.style.background=fullLive||protectionOnly?'#14532d':'#78350f';liveState.style.animation=fullLive?'bt-live-pulse 1.1s ease-in-out infinite':'none';
      forceStart.textContent=fullLive?'⚡ AUTO TRADING ARMED':'⚡ FORCE START AUTO TRADING';
      forceStart.style.opacity=fullLive?'.85':'1';
      actionStatus.textContent=fullLive
        ?'🟢 LIVE · NETLIFY AUTO TRADER ARMED · '+(live.heartbeat?.status||'WAITING FOR SIGNAL').replaceAll('_',' ')
        :live.schedulerHeartbeat?.status==='FAILED'?'NETLIFY SCHEDULER ERROR · '+String(live.schedulerHeartbeat.reason||'UNKNOWN').replaceAll('_',' ')
        :protectionOnly?'EXIT-ONLY PROTECTION IS ARMED · use yellow FORCE START AUTO TRADING to enable Pro Scalper entries.':'Yellow FORCE START AUTO TRADING arms Pro Scalper. Green START PROTECTION only protects existing positions.';
      actionStatus.style.color=fullLive||protectionOnly?'#4ade80':'#cbd5e1';
      accountList.replaceChildren();
      if(d.manualPositionsError){
        const err=document.createElement('small');err.textContent='Kalshi position read unavailable: '+d.manualPositionsError;err.style.color='#fbbf24';accountList.append(err);
      }else if(!Array.isArray(d.manualPositions)||!d.manualPositions.length){
        const empty=document.createElement('small');empty.textContent='No open Kalshi positions detected. Live auto trading can still be armed; the account will be checked again automatically.';empty.style.cssText='display:block;padding:9px;border:1px solid #334155;border-radius:9px;color:#cbd5e1';accountList.append(empty);
      }else{
        let totalCents=0,valued=0,totalQty=0;
        for(const p of d.manualPositions){
          const side=String(p.side||'').toLowerCase(),bid=Number(p.bidCents),qty=Number(p.qty)||0,pnl=Number(p.estimatedPnlCents);
          const fresh=Number.isFinite(p.quoteAt)&&Date.now()-p.quoteAt>=0&&Date.now()-p.quoteAt<=15000&&Number.isFinite(bid)&&bid>0;
          const card=document.createElement('div');card.style.cssText='margin:8px 0;padding:10px;border:1px solid #475569;border-radius:10px;background:#0b1220';
          const name=document.createElement('strong');name.textContent=p.ticker+' · '+side.toUpperCase();
          const value=document.createElement('strong');value.textContent=fresh&&Number.isFinite(pnl)?(pnl>=0?'+':'−')+'$'+(Math.abs(pnl)/100).toFixed(2):'WAITING FOR FRESH BID';value.style.cssText='display:block;font-size:22px;color:'+(pnl>=0?'#4ade80':'#fda4af');
          const detail=document.createElement('small');detail.textContent='ENTRY '+(Number.isFinite(Number(p.entryCents))?Number(p.entryCents).toFixed(1)+'¢':'—')+' · LIVE BID '+(fresh?bid.toFixed(1)+'¢':'—')+' · '+qty+' contracts';
          card.append(name,value,detail);accountList.append(card);
          if(fresh&&Number.isFinite(pnl)){totalCents+=pnl;valued++;}totalQty+=qty;
        }
        const total=document.createElement('p');total.textContent='TOTAL OPEN P&L '+(valued?(totalCents>=0?'+':'−')+'$'+(Math.abs(totalCents)/100).toFixed(2):'WAITING FOR LIVE BIDS')+' · '+totalQty+' contracts';accountList.append(total);
      }
    }catch(error){
      // A failed status read must not permanently disable START. The POST
      // endpoint performs its own owner, snapshot, risk and lock validation.
      forceStart.disabled=false;start.disabled=false;stop.disabled=true;liveState.textContent='● AUTO TRADING STATUS UNAVAILABLE';liveState.style.borderColor='#f59e0b';liveState.style.background='#78350f';
      actionStatus.textContent='STATUS UNAVAILABLE · '+error.message+' · Yellow FORCE START remains available; Netlify will validate the account before arming.';
      actionStatus.style.color='#fbbf24';
    }
  }
  async function protectionAction(action){
    const isStart=action==='protect-start',stopLive=action==='protect-stop'&&liveTraderEnabled;
    if((stop.disabled&&action==='protect-stop'&&!stopLive))return;
    if(isStart&&!window.confirm('START EXIT-ONLY PROTECTION? This manages verified existing positions; it does not open new trades.'))return;
    if(stopLive&&!window.confirm('STOP LIVE AUTO TRADING? New entries stop. Existing Kalshi positions are not automatically liquidated.'))return;
    if(!isStart&&!stopLive&&!window.confirm('STOP EXIT PROTECTION? Existing positions are not automatically liquidated.'))return;
    start.disabled=true;stop.disabled=true;
    actionStatus.textContent=isStart?'Starting exit-only position protection…':'Stopping live execution…';
    try{
      const endpoint=stopLive?'/.netlify/functions/netlify-auto-trader-control':'/.netlify/functions/kalshi-live-control';
      const serverAction=stopLive?'stop':action;
      const confirmation=isStart?'START_POSITION_PROTECTION':undefined;
      const response=await fetch(endpoint,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:serverAction,confirmation})});
      const data=await response.json();
      if(!response.ok)throw Error((data.error||'HTTP '+response.status)+(data.reason?' · '+data.reason:''));
      actionStatus.textContent=isStart?'🟢 EXIT-ONLY PROTECTION STARTED. Auto entries remain off.':'Live execution stopped. Existing positions were not liquidated.';
      actionStatus.style.color=isStart||stopLive?'#4ade80':'#fbbf24';
      await refreshProtectionButtons();
    }catch(error){actionStatus.textContent='ACTION FAILED: '+error.message;actionStatus.style.color='#fda4af';await refreshProtectionButtons();}
  }
  async function authenticateKalshi(){
    authenticate.disabled=true;
    actionStatus.textContent='CHECKING SAVED KALSHI CREDENTIALS · read-only authentication…';
    actionStatus.style.color='#bfdbfe';
    try{
      const statusResponse=await fetch('/.netlify/functions/kalshi-credentials',{credentials:'same-origin',cache:'no-store'});
      const status=await statusResponse.json();
      if(!statusResponse.ok)throw Error(status.error||'CREDENTIAL_STATUS_HTTP_'+statusResponse.status);
      if(!status.credentialsStored){
        throw Error(status.reason||'NO_ENCRYPTED_KALSHI_CREDENTIALS_SAVED · connect a newly generated Kalshi API key first.');
      }
      if(status.connected===true){
        actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
        actionStatus.style.color='#4ade80';
        return;
      }
      const response=await fetch('/.netlify/functions/kalshi-credentials',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'authenticate'})});
      const data=await response.json();
      if(!response.ok)throw Error(data.error||'KALSHI_AUTHENTICATION_FAILED');
      actionStatus.textContent='KALSHI AUTHENTICATED · read-only verification succeeded. Press yellow FORCE START to run live readiness checks.';
      actionStatus.style.color='#4ade80';
    }catch(error){
      actionStatus.textContent='KALSHI AUTHENTICATION FAILED · '+error.message;
      actionStatus.style.color='#fda4af';
    }finally{authenticate.disabled=false;}
  }
  async function forceStartAutoTrading(){
    if(liveTraderEnabled){actionStatus.textContent='LIVE AUTO TRADING IS ALREADY ARMED · waiting for Pro Scalper signals.';actionStatus.style.color='#4ade80';return;}
    if(!window.confirm('FORCE START LIVE AUTO TRADING? It follows qualified Pro Scalper signals until STOP PROTECTION. Limits remain $1/order, $5 daily spend, $3 daily loss, one open position, $5 maximum exposure.'))return;
    forceStart.disabled=true;start.disabled=true;stop.disabled=true;
    actionStatus.textContent='VERIFYING KALSHI ACCOUNT · checking positions, risk limits and execution lock…';
    const postControl=async(action,extra={})=>{
      const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
      const data=await response.json();
      if(!response.ok){const error=new Error(data.error||'HTTP '+response.status);error.code=data.error||'HTTP_'+response.status;error.detail=data.reason||null;throw error;}
      return data;
    };
    try{
      let data;
      try{
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }catch(firstError){
        const recoverable=['STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED','SETTLEMENT_MISMATCH','SETTLEMENT_REVENUE_MISMATCH'].includes(firstError.code);
        if(!recoverable)throw firstError;
        actionStatus.textContent='SAFE RECOVERY · checking Kalshi positions and resting orders before clearing stale bot history…';
        const flat=await postControl('force-flat-check');
        if(flat.verifiedFlat!==true)throw firstError;
        actionStatus.textContent='ACCOUNT VERIFIED FLAT · retrying FORCE START…';
        data=await postControl('force-start',{confirmation:'START_REAL_MONEY_WITH_LIMITS'});
      }
      actionStatus.textContent='🟢 LIVE AUTO TRADING ARMED · '+(data.status||'ARMED_WAITING')+' · stays on until STOP PROTECTION.';
      actionStatus.style.color='#4ade80';
    }catch(error){actionStatus.textContent='FORCE START FAILED · '+error.code+(error.detail?' · '+error.detail:'')+(error.message!==error.code?' · '+error.message:'');actionStatus.style.color='#fda4af';}
    await refreshProtectionButtons();
  }
  authenticate.addEventListener('click',authenticateKalshi);
  forceStart.addEventListener('click',forceStartAutoTrading);
  start.addEventListener('click',()=>protectionAction('protect-start'));
  stop.addEventListener('click',()=>protectionAction('protect-stop'));
  refreshProtectionButtons();setInterval(refreshProtectionButtons,60000);
  return panel;
}
function renderManualPositionPanel(){
 const panel=mountManualPositionPanel();if(!panel)return;
 repaintNetlifyBotTradeView();
 const status=$('btManualPositionStatus'),list=$('btManualPositionRows');
 const positions=readManualPositionsForPanel(),entries=Object.entries(positions).filter(([,p])=>p&&typeof p==='object');
 list.replaceChildren();
 const fresh=Number.isFinite(latestPositionQuoteAt)&&Date.now()-latestPositionQuoteAt>=0&&Date.now()-latestPositionQuoteAt<=15000;
 status.textContent=fresh?'● Kalshi quote feed updating · last batch '+Math.max(0,Math.floor((Date.now()-latestPositionQuoteAt)/1000))+'s ago':'⚠ Kalshi quote feed stale or unavailable · no current exit valuation';
 status.style.color=fresh?'#4ade80':'#fbbf24';
 let aggregatePnl=0,valuedPositions=0;
 if(!entries.length){const empty=document.createElement('p');empty.textContent='No local browser entries. Your actual Kalshi account positions are displayed above.';empty.style.fontSize='13px';list.append(empty);}
 for(const [asset,p] of entries){
  const card=document.createElement('article');card.style.cssText='padding:11px;margin:8px 0;border:1px solid #475569;border-radius:10px;background:#0b1220';
  const side=String(p.side||'').toLowerCase(),market=latestPositionQuotes.find(row=>row.asset===asset)?.market;
  const advice=positionAdvice(p,market,latestPositionQuoteAt,engineSignals.find(sig=>sig.asset===asset));
  const bid=market&&market.ticker===p.ticker?price(market,side==='up'?'yes_bid':'no_bid'):NaN;
  const bidFresh=fresh&&market?.ticker===p.ticker&&Number.isFinite(bid)&&bid>0;
  const entry=Number(p.entry),qty=Number(p.qty)||1,fees=Number(p.fees)||0;
  const estimated=bidFresh&&Number.isFinite(entry)?(bid-entry)*qty/100-fees:NaN;
  if(Number.isFinite(estimated)){aggregatePnl+=estimated;valuedPositions++;}
  const title=document.createElement('strong');title.textContent=asset+' · '+String(p.side||'').toUpperCase()+' · '+(p.ticker||'Contract not matched');title.style.cssText='display:block;font-size:14px';
  const pnl=document.createElement('div');pnl.style.cssText='margin:9px 0;padding:10px 12px;border:2px solid '+(Number.isFinite(estimated)?(estimated>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:12px;background:'+(Number.isFinite(estimated)?(estimated>=0?'#052e16':'#450a0a'):'#172033');
  const pnlLabel=document.createElement('span');pnlLabel.textContent='LIVE P&L';pnlLabel.style.cssText='display:block;font-size:11px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
  const pnlValue=document.createElement('strong');const pnlText=Number.isFinite(estimated)?((estimated>=0?'+':'−')+'$'+Math.abs(estimated).toFixed(2)):'—';pnlValue.textContent=pnlText;pnlValue.style.cssText='display:block;font-size:clamp(28px,5vw,40px);line-height:1.05;font-weight:1000;color:'+(Number.isFinite(estimated)?(estimated>=0?'#4ade80':'#fda4af'):'#cbd5e1');
  const pnlNote=document.createElement('small');pnlNote.textContent=bidFresh?'estimated at executable Kalshi bid · fees included':'waiting for fresh matching Kalshi bid';pnlNote.style.cssText='font-size:10px;color:#cbd5e1';
  pnl.append(pnlLabel,pnlValue,pnlNote);
  const quote=document.createElement('div');quote.style.cssText='margin-top:7px;font-size:13px;line-height:1.55';
  quote.textContent='ENTRY '+(Number.isFinite(entry)?entry.toFixed(1)+'¢':'—')+' · LIVE EXIT BID '+(bidFresh?bid.toFixed(1)+'¢':'STALE / NO MATCH')+' · QTY '+qty+' · quote age '+(bidFresh?Math.floor((Date.now()-latestPositionQuoteAt)/1000)+'s':'unverified');
  const decision=document.createElement('div');decision.style.cssText='margin-top:8px;padding:8px;border-radius:8px;font-weight:900;font-size:14px;background:#1e293b';
  const exitReady=bidFresh&&advice?.exit===true;decision.textContent=!bidFresh?'WAIT · LIVE BID NOT VERIFIED':advice?.action||'HOLD';decision.style.color=exitReady?'#fb7185':!bidFresh?'#fbbf24':'#a7f3d0';
  const explanation=document.createElement('small');explanation.style.cssText='display:block;margin-top:5px;font-size:11px;line-height:1.45;opacity:.9';
  explanation.textContent=exitReady?'EXIT SIGNAL · NOT EXECUTED BY THIS BROWSER TRACKER. '+(advice.reason||''):(advice?.reason||'Waiting for a fresh matching Kalshi bid.');
  card.append(title,pnl,quote,decision,explanation);list.append(card);
 }
 const total=document.createElement('div');total.style.cssText='margin:0 0 12px;padding:13px;border:2px solid '+(valuedPositions?(aggregatePnl>=0?'#22c55e':'#fb7185'):'#64748b')+';border-radius:14px;background:'+(valuedPositions?(aggregatePnl>=0?'#052e16':'#450a0a'):'#172033');
 const totalLabel=document.createElement('div');totalLabel.textContent='TOTAL OPEN POSITION P&L';totalLabel.style.cssText='font-size:12px;font-weight:1000;letter-spacing:.08em;color:#d1fae5';
 const totalValue=document.createElement('strong');totalValue.textContent=valuedPositions?(aggregatePnl>=0?'+':'−')+'$'+Math.abs(aggregatePnl).toFixed(2):'—';totalValue.style.cssText='display:block;margin:3px 0;font-size:clamp(34px,6vw,48px);line-height:1.05;font-weight:1000;color:'+(valuedPositions?(aggregatePnl>=0?'#4ade80':'#fda4af'):'#cbd5e1');
 const totalNote=document.createElement('small');totalNote.textContent=valuedPositions?valuedPositions+' browser-tracked position(s) with fresh matching bids':'No browser-tracked position with a fresh matching bid';totalNote.style.cssText='font-size:10px;color:#cbd5e1';
 total.append(totalLabel,totalValue,totalNote);list.prepend(total);
 const history=readManualExitHistory();
 if(history.length){const heading=document.createElement('strong');heading.textContent='RECENT RECORDED EXITS';heading.style.cssText='display:block;margin:12px 0 5px;font-size:12px';list.append(heading);
  for(const item of history.slice(-5).reverse()){const row=document.createElement('small');row.style.cssText='display:block;padding:5px 0;border-top:1px solid #334155;font-size:11px';
   row.textContent=item.asset+' '+String(item.side).toUpperCase()+' · '+item.ticker+' · exit '+Number(item.exitCents).toFixed(1)+'¢ · '+(Number(item.pnl)>=0?'+':'−')+'$'+Math.abs(Number(item.pnl)).toFixed(2)+' · '+new Date(item.closedAt).toLocaleTimeString()+' · USER-REPORTED, NOT EXCHANGE-VERIFIED';list.append(row);}
 }
}
window.addEventListener('banktrades:premium-contracts',renderManualPositionPanel);
window.addEventListener('storage',event=>{if(event.key==='banktrades:manual-positions:v1'||event.key===manualExitHistoryKey)renderManualPositionPanel();});
document.addEventListener('DOMContentLoaded',renderManualPositionPanel);
setInterval(()=>{if(!document.hidden)renderManualPositionPanel()},1000);
})()
