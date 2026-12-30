(()=>{'use strict';
const root=document.getElementById('proScalperChart');
if(!root||root.dataset.tvChartMounted)return;
root.dataset.tvChartMounted='1';
const status=document.getElementById('proScalperChartStatus');
const note=document.getElementById('proScalperChartNote');
const libraries=[
 'https://cdn.jsdelivr.net/npm/lightweight-charts@4.2.2/dist/lightweight-charts.standalone.production.js',
 'https://unpkg.com/lightweight-charts@4.2.2/dist/lightweight-charts.standalone.production.js'
];
let chart,candles,ema9Series,ema21Series,ema50Series,ema200Series,vwapSeries,volumeSeries,rsiChart,rsiSeries,macdSeries;
let candlesData=[],lastCandleAt=0,position=null,pollTimer=null,pollBusy=false,libraryIndex=0,markers=[];
const lines={support:null,resistance:null,target1:null,target2:null,stop:null};
const toggles={ema9:true,ema21:true,ema50:false,ema200:false,vwap:true,volume:true,levels:true,targets:true,rsi:true,macd:false};
const controls=document.createElement('div');
const alerts=document.createElement('div');
const indicatorRoot=document.createElement('div');
const signalFlash=document.createElement('div');
let lastFlashKey='';
signalFlash.setAttribute('aria-live','polite');
signalFlash.style.cssText='display:none;position:absolute;z-index:20;top:12px;left:12px;right:12px;width:max-content;max-width:calc(100% - 24px);padding:9px 13px;border-radius:10px;border:2px solid #35dda0;background:rgba(4,18,29,.96);color:#35dda0;font-size:13px;font-weight:950;letter-spacing:.35px;box-shadow:0 0 16px rgba(53,221,160,.45);pointer-events:none;';
root.style.position='relative';
root.append(signalFlash);
const signalFlashStyle=document.createElement('style');
signalFlashStyle.textContent='@keyframes btpSignalPulse{0%,100%{opacity:1;transform:scale(1);filter:brightness(1)}50%{opacity:.48;transform:scale(1.035);filter:brightness(1.8)}}.btp-signal-flash{animation:btpSignalPulse .48s ease-in-out 4;}';
document.head.append(signalFlashStyle);
function flashSignal(text,direction,isSell){
 const color=isSell?'#ff526b':'#35dda0';
 signalFlash.textContent=text;
 signalFlash.style.borderColor=color;signalFlash.style.color=color;
 signalFlash.style.boxShadow='0 0 18px '+color+'88';
 signalFlash.style.display='block';
 signalFlash.classList.remove('btp-signal-flash');
 void signalFlash.offsetWidth;
 signalFlash.classList.add('btp-signal-flash');
 window.clearTimeout(signalFlash._hideTimer);
 signalFlash._hideTimer=window.setTimeout(()=>{signalFlash.style.display='none';},2400);
}
controls.style.cssText='display:flex;gap:7px;flex-wrap:wrap;margin:10px 0';
alerts.style.cssText='display:flex;gap:8px;flex-wrap:wrap;margin:8px 0;font-size:12px';
indicatorRoot.style.cssText='width:100%;height:145px;min-height:125px;margin-top:8px;border:1px solid #30415c;border-radius:10px;overflow:hidden';
const tools=[['ema9','EMA 9'],['ema21','EMA 21'],['ema50','EMA 50'],['ema200','EMA 200'],['vwap','VWAP'],['volume','VOLUME'],['levels','AUTO S/R'],['targets','ATR TARGETS'],['rsi','RSI 14'],['macd','MACD']];
for(const [key,label] of tools){
 const button=document.createElement('button');button.type='button';button.textContent=label;
 button.style.cssText='border:1px solid #45617f;border-radius:18px;padding:7px 10px;background:#10233b;color:#dcecff;font-size:10px;font-weight:850';
 button.addEventListener('click',()=>{toggles[key]=!toggles[key];button.style.opacity=toggles[key]?'1':'.42';applyVisibility();});
 controls.append(button);
}
root.before(controls);root.after(alerts);alerts.after(indicatorRoot);
function setStatus(value,good=false){if(status){status.textContent=value;status.style.color=good?'#50e6b4':'#ffd477';}}
function pill(text,color='#cfe0f5'){
 const p=document.createElement('span');p.textContent=text;p.style.cssText='padding:5px 8px;border:1px solid #30415c;border-radius:8px;color:'+color+';background:#0c192a';alerts.append(p);
}
function ema(values,period){let out=[],v=null,k=2/(period+1);for(const x of values){v=v===null?x.close:x.close*k+v*(1-k);out.push({time:x.time,value:v});}return out;}
function vwap(values){let pv=0,vol=0;return values.map(x=>{const typical=(x.high+x.low+x.close)/3;pv+=typical*x.volume;vol+=x.volume;return {time:x.time,value:vol?pv/vol:typical};});}
function rsi(values,period=14){const out=[];let gain=0,loss=0;for(let i=1;i<values.length;i++){const d=values[i].close-values[i-1].close;if(i<=period){gain+=Math.max(d,0);loss+=Math.max(-d,0);if(i===period){gain/=period;loss/=period;out.push({time:values[i].time,value:loss===0?100:100-100/(1+gain/loss)});}}else{gain=(gain*(period-1)+Math.max(d,0))/period;loss=(loss*(period-1)+Math.max(-d,0))/period;out.push({time:values[i].time,value:loss===0?100:100-100/(1+gain/loss)});}}return out;}
function macd(values){let fast=null,slow=null,signal=null;const out=[];for(const x of values){fast=fast===null?x.close:x.close*(2/13)+fast*(11/13);slow=slow===null?x.close:x.close*(2/27)+slow*(25/27);const m=fast-slow;signal=signal===null?m:m*(2/10)+signal*(8/10);out.push({time:x.time,value:m-signal});}return out;}
function atr(values,period=14){if(values.length<period+1)return null;let total=0;for(let i=values.length-period;i<values.length;i++){const x=values[i],prev=values[i-1];total+=Math.max(x.high-x.low,Math.abs(x.high-prev.close),Math.abs(x.low-prev.close));}return total/period;}
function setLine(key,price,color,title,style=2){if(!Number.isFinite(price))return;if(lines[key])candles.removePriceLine(lines[key]);lines[key]=candles.createPriceLine({price,color,lineWidth:2,lineStyle:style,axisLabelVisible:true,title});}
function calculateLevels(){
 if(candlesData.length<25)return;
 const sample=candlesData.slice(-300),highs=[],lows=[];
 for(let i=2;i<sample.length-2;i++){const x=sample[i];if(x.high>sample[i-1].high&&x.high>sample[i-2].high&&x.high>=sample[i+1].high&&x.high>=sample[i+2].high)highs.push(x.high);if(x.low<sample[i-1].low&&x.low<sample[i-2].low&&x.low<=sample[i+1].low&&x.low<=sample[i+2].low)lows.push(x.low);}
 const price=sample.at(-1).close;
 const resistance=highs.filter(x=>x>price).sort((a,b)=>a-b)[0]??highs.sort((a,b)=>Math.abs(a-price)-Math.abs(b-price))[0];
 const support=lows.filter(x=>x<price).sort((a,b)=>b-a)[0]??lows.sort((a,b)=>Math.abs(a-price)-Math.abs(b-price))[0];
 if(Number.isFinite(support))setLine('support',support,'#35dda0','SUPPORT');
 if(Number.isFinite(resistance))setLine('resistance',resistance,'#ff8a8a','RESISTANCE');
 const range=atr(candlesData,14);
 if(Number.isFinite(range)&&range>0){
  setLine('target1',price+range,'#4ade80','ATR +1');
  setLine('target2',price-range,'#fb7185','ATR -1');
  setLine('stop',price-range*.65,'#facc15','ATR RISK REF',3);
 }
}
function applyVisibility(){
 if(!chart)return;
 ema9Series.applyOptions({visible:toggles.ema9});ema21Series.applyOptions({visible:toggles.ema21});
 ema50Series.applyOptions({visible:toggles.ema50});ema200Series.applyOptions({visible:toggles.ema200});
 vwapSeries.applyOptions({visible:toggles.vwap});volumeSeries.applyOptions({visible:toggles.volume});
 if(rsiChart)rsiChart.applyOptions({width:Math.max(320,indicatorRoot.clientWidth||320)});
 if(rsiSeries)rsiSeries.applyOptions({visible:toggles.rsi});
 if(macdSeries)macdSeries.applyOptions({visible:toggles.macd});
 for(const key of ['support','resistance'])if(lines[key])lines[key].applyOptions({lineVisible:toggles.levels});
 for(const key of ['target1','target2','stop'])if(lines[key])lines[key].applyOptions({lineVisible:toggles.targets});
}
function renderIndicators(){
 if(!candlesData.length)return;
 ema9Series.setData(ema(candlesData,9));ema21Series.setData(ema(candlesData,21));
 ema50Series.setData(ema(candlesData,50));ema200Series.setData(ema(candlesData,200));
 vwapSeries.setData(vwap(candlesData));volumeSeries.setData(candlesData.map(x=>({time:x.time,value:x.volume,color:x.close>=x.open?'#237b62':'#9d4557'})));
 rsiSeries.setData(rsi(candlesData));macdSeries.setData(macd(candlesData));
 applyVisibility();
}
function candleShape(x){
 const range=Math.max(x.high-x.low,1e-12),body=Math.abs(x.close-x.open);
 const upper=x.high-Math.max(x.open,x.close),lower=Math.min(x.open,x.close)-x.low;
 return {range,body,upper,lower,bull:x.close>x.open,bear:x.close<x.open,small:body/range<=.32};
}
function detectCandleSignals(values){
 const out=[],start=Math.max(4,values.length-500);
 const add=(i,direction,name)=>out.push({index:i,time:values[i].time,direction,name});
 for(let i=start;i<values.length;i++){
  const a=values[i-3],b=values[i-2],c=values[i-1],d=values[i],p=candleShape(c),q=candleShape(d),bs=candleShape(b);
  if(!a||!b||!c)continue;
  const prior=values.slice(Math.max(0,i-6),i-1);
  const rising=prior.length>=3&&prior.at(-1).close>prior[0].close;
  const falling=prior.length>=3&&prior.at(-1).close<prior[0].close;
  if(falling&&p.lower>=Math.max(p.body*2,p.range*.48)&&p.upper<=p.range*.22&&q.bull&&d.close>c.high)add(i,'up','HAMMER');
  else if(rising&&p.lower>=Math.max(p.body*2,p.range*.48)&&p.upper<=p.range*.22&&q.bear&&d.close<c.low)add(i,'down','HANGING MAN');
  else if(rising&&p.upper>=Math.max(p.body*2,p.range*.48)&&p.lower<=p.range*.22&&q.bear&&d.close<c.low)add(i,'down','SHOOTING STAR');
  else if(bs.bear&&p.small&&q.bull&&d.close>(b.open+b.close)/2)add(i,'up','MORNING STAR');
  else if(bs.bull&&p.small&&q.bear&&d.close<(b.open+b.close)/2)add(i,'down','EVENING STAR');
  else if(bs.bear&&p.bull&&Math.min(c.open,c.close)>Math.min(b.open,b.close)&&Math.max(c.open,c.close)<Math.max(b.open,b.close)&&q.bull&&d.close>b.open)add(i,'up','THREE INSIDE UP');
  else if(bs.bull&&p.bear&&Math.min(c.open,c.close)>Math.min(b.open,b.close)&&Math.max(c.open,c.close)<Math.max(b.open,b.close)&&q.bear&&d.close<b.open)add(i,'down','THREE INSIDE DOWN');
  else if(bs.bear&&p.bull&&c.open<b.close&&c.close>b.open&&q.bull&&d.close>c.close)add(i,'up','THREE OUTSIDE UP');
  else if(bs.bull&&p.bear&&c.open>b.close&&c.close<b.open&&q.bear&&d.close<c.close)add(i,'down','THREE OUTSIDE DOWN');
  else if(i>=4){
   const x=values[i-4],y=values[i-3],z=values[i-2],w=values[i-1];
   const bullishBreak=x.close<x.open&&y.close<y.open&&candleShape(z).small&&w.close>w.open&&d.close>d.open&&d.close>x.open;
   const bearishBreak=x.close>x.open&&y.close>y.open&&candleShape(z).small&&w.close<w.open&&d.close<d.open&&d.close<x.open;
   if(bullishBreak)add(i,'up','BULLISH BREAKAWAY');
   else if(bearishBreak)add(i,'down','BEARISH BREAKAWAY');
  }
 }
 
 // Indicator-confirmed signals modeled from the ForexBee examples:
 // Elder Force Index (EFI), Fisher Transform, ATR bands, Gator, and chart structures.
 const close=values.map(x=>x.close),volume=values.map(x=>x.volume||0);
 const emaValues=(period)=>{let v=null;const k=2/(period+1);return close.map(x=>{v=v===null?x:x*k+v*(1-k);return v;});};
 const efiRaw=values.map((x,i)=>i?((x.close-values[i-1].close)*(x.volume||0)):0);
 const efi=(()=>{let v=0;return efiRaw.map(x=>{v=v*.8+x*.2;return v;});})();
 const fisher=(()=>{let prev=0,prevF=0;return values.map((x,i)=>{const slice=values.slice(Math.max(0,i-9),i+1);const hi=Math.max(...slice.map(z=>z.high)),lo=Math.min(...slice.map(z=>z.low));const mid=hi===lo?0:2*((x.close-lo)/(hi-lo)-.5);const value=Math.max(-.999,Math.min(.999,.33*mid+.67*prev));const f=.5*Math.log((1+value)/(1-value))+.5*prevF;prev=value;prevF=f;return f;});})();
 const atrs=values.map((x,i)=>{if(i<14)return 0;let sum=0;for(let j=i-13;j<=i;j++){const prev=values[j-1];sum+=Math.max(values[j].high-values[j].low,Math.abs(values[j].high-prev.close),Math.abs(values[j].low-prev.close));}return sum/14;});
 const ema21Signal=emaValues(21),lips=emaValues(5),teeth=emaValues(8),jaw=emaValues(13);
 const swingHigh=(i,n)=>Math.max(...values.slice(Math.max(0,i-n),i).map(x=>x.high));
 const swingLow=(i,n)=>Math.min(...values.slice(Math.max(0,i-n),i).map(x=>x.low));
 for(let i=Math.max(start,20);i<values.length;i++){
  const prev=i-1,bar=values[i],old=values[prev];
  const efiUp=efi[prev]<=0&&efi[i]>0,efiDown=efi[prev]>=0&&efi[i]<0;
  const fisherUp=fisher[prev]<=0&&fisher[i]>0,fisherDown=fisher[prev]>=0&&fisher[i]<0;
  const atrUp=bar.close>ema21Signal[i]+2*atrs[i]&&old.close<=ema21Signal[prev]+2*atrs[prev];
  const atrDown=bar.close<ema21Signal[i]-2*atrs[i]&&old.close>=ema21Signal[prev]-2*atrs[prev];
  const gatorUp=lips[i]>teeth[i]&&teeth[i]>jaw[i]&&bar.close>lips[i]&&lips[prev]<=teeth[prev];
  const gatorDown=lips[i]<teeth[i]&&teeth[i]<jaw[i]&&bar.close<lips[i]&&lips[prev]>=teeth[prev];
  const box=values.slice(Math.max(0,i-20),i);
  const boxHigh=Math.max(...box.map(x=>x.high)),boxLow=Math.min(...box.map(x=>x.low));
  const boxRange=boxHigh-boxLow,boxFlat=boxRange>0&&boxRange/Math.max(bar.close,1)<.0035;
  const rectangleUp=boxFlat&&bar.close>boxHigh&&old.close<=boxHigh;
  const rectangleDown=boxFlat&&bar.close<boxLow&&old.close>=boxLow;
  const highs=[],lows=[];
  for(let j=Math.max(2,i-18);j<i-2;j++){
   if(values[j].high>values[j-1].high&&values[j].high>values[j-2].high&&values[j].high>=values[j+1].high&&values[j].high>=values[j+2].high)highs.push(values[j].high);
   if(values[j].low<values[j-1].low&&values[j].low<values[j-2].low&&values[j].low<=values[j+1].low&&values[j].low<=values[j+2].low)lows.push(values[j].low);
  }
  const megaphone=highs.length>=2&&lows.length>=2&&highs.at(-1)>highs[0]&&lows.at(-1)<lows[0];
  const megaphoneUp=megaphone&&bar.close>highs.at(-1)&&old.close<=highs.at(-1);
  const megaphoneDown=megaphone&&bar.close<lows.at(-1)&&old.close>=lows.at(-1);
  // EFI/Fisher are momentum confirmations; require price direction to agree.
  if(efiUp&&bar.close>old.close)add(i,'up','ELDER FORCE INDEX');
  else if(efiDown&&bar.close<old.close)add(i,'down','ELDER FORCE INDEX');
  if(fisherUp&&bar.close>old.close)add(i,'up','FISHER CROSSOVER');
  else if(fisherDown&&bar.close<old.close)add(i,'down','FISHER CROSSOVER');
  if(atrUp)add(i,'up','ATR BAND BREAKOUT');
  else if(atrDown)add(i,'down','ATR BAND BREAKOUT');
  if(gatorUp)add(i,'up','GATOR TREND');
  else if(gatorDown)add(i,'down','GATOR TREND');
  if(rectangleUp)add(i,'up','BULLISH RECTANGLE BREAKOUT');
  else if(rectangleDown)add(i,'down','BEARISH RECTANGLE BREAKDOWN');
  if(megaphoneUp)add(i,'up','MEGAPHONE BREAKOUT');
  else if(megaphoneDown)add(i,'down','MEGAPHONE BREAKDOWN');
 }

 // Expanded candle, structure, momentum, and price-action library.
 // Signals are confirmed on the current completed candle; all calculations use prior bars only.
 const candleStart=Math.max(20,values.length-500);
 const pivots=[];
 for(let j=Math.max(2,candleStart-80);j<values.length-2;j++){
  const x=values[j],left=values[j-1],left2=values[j-2],right=values[j+1],right2=values[j+2];
  if(x.high>left.high&&x.high>left2.high&&x.high>=right.high&&x.high>=right2.high)pivots.push({i:j,type:'H',price:x.high});
  if(x.low<left.low&&x.low<left2.low&&x.low<=right.low&&x.low<=right2.low)pivots.push({i:j,type:'L',price:x.low});
 }
 const near=(x,y,tolerance)=>Math.abs(x-y)<=Math.max(Math.abs(y)*tolerance,1e-10);
 for(let i=candleStart;i<values.length;i++){
  const x=values[i],p=values[i-1],p2=values[i-2],s=candleShape(x),ps=candleShape(p);
  const body=Math.abs(x.close-x.open),prevBody=Math.abs(p.close-p.open);
  const bullishEngulf=s.bull&&ps.bear&&x.open<=p.close&&x.close>=p.open&&body>prevBody*.9;
  const bearishEngulf=s.bear&&ps.bull&&x.open>=p.close&&x.close<=p.open&&body>prevBody*.9;
  if(bullishEngulf)add(i,'up','BULLISH ENGULFING');
  else if(bearishEngulf)add(i,'down','BEARISH ENGULFING');
  const insideBull=ps.bear&&s.bull&&x.open>p.close&&x.close<p.open&&x.close>(p.open+p.close)/2;
  const insideBear=ps.bull&&s.bear&&x.open<p.close&&x.close>p.open&&x.close<(p.open+p.close)/2;
  if(insideBull)add(i,'up','BULLISH HARAMI');
  else if(insideBear)add(i,'down','BEARISH HARAMI');
  if(s.lower>=s.range*.62&&s.body<=s.range*.28&&s.upper<=s.range*.18&&x.close>=x.low+s.range*.65)add(i,'up','BULLISH PIN BAR');
  else if(s.upper>=s.range*.62&&s.body<=s.range*.28&&s.lower<=s.range*.18&&x.close<=x.low+s.range*.35)add(i,'down','BEARISH PIN BAR');
  if(s.lower>=s.range*.7&&s.body<=s.range*.08)add(i,'up','DRAGONFLY DOJI');
  else if(s.upper>=s.range*.7&&s.body<=s.range*.08)add(i,'down','GRAVESTONE DOJI');
  if(i>=3){
   const a=values[i-3],b=values[i-2],cc=values[i-1];
   const soldier=candleShape(a).bull&&candleShape(b).bull&&candleShape(cc).bull&&a.close<b.close&&b.close<cc.close&&candleShape(a).body>(a.high-a.low)*.45;
   const crow=candleShape(a).bear&&candleShape(b).bear&&candleShape(cc).bear&&a.close>b.close&&b.close>cc.close;
   if(soldier&&x.close>cc.close)add(i,'up','THREE WHITE SOLDIERS');
   else if(crow&&x.close<cc.close)add(i,'down','THREE BLACK CROWS');
   const piercing=candleShape(b).bear&&candleShape(cc).bull&&cc.open<b.close&&cc.close>(b.open+b.close)/2&&cc.close<b.open;
   const darkCloud=candleShape(b).bull&&candleShape(cc).bear&&cc.open>b.close&&cc.close<(b.open+b.close)/2&&cc.close>b.open;
   if(piercing&&x.close>cc.close)add(i,'up','PIERCING LINE');
   else if(darkCloud&&x.close<cc.close)add(i,'down','DARK CLOUD COVER');
  }
  const local=values.slice(Math.max(0,i-24),i);
  const hi=Math.max(...local.map(z=>z.high)),lo=Math.min(...local.map(z=>z.low));
  const priorHigh=Math.max(...values.slice(Math.max(0,i-12),i-1).map(z=>z.high));
  const priorLow=Math.min(...values.slice(Math.max(0,i-12),i-1).map(z=>z.low));
  // Liquidity sweep and rejection: wick takes a prior extreme, then closes back inside.
  if(x.low<priorLow&&x.close>priorLow&&s.lower>s.body*1.2)add(i,'up','BULLISH LIQUIDITY SWEEP');
  else if(x.high>priorHigh&&x.close<priorHigh&&s.upper>s.body*1.2)add(i,'down','BEARISH LIQUIDITY SWEEP');
  // Break-and-retest of a recently confirmed range edge.
  const rangeHigh=Math.max(...values.slice(Math.max(0,i-18),i-3).map(z=>z.high));
  const rangeLow=Math.min(...values.slice(Math.max(0,i-18),i-3).map(z=>z.low));
  if(p.close>rangeHigh&&x.low<=rangeHigh&&x.close>rangeHigh)add(i,'up','BULLISH BREAK-RETEST');
  else if(p.close<rangeLow&&x.high>=rangeLow&&x.close<rangeLow)add(i,'down','BEARISH BREAK-RETEST');
  // Repeated pivot tests: double tops/bottoms and three-tap levels.
  const recentH=pivots.filter(v=>v.type==='H'&&v.i>=i-55&&v.i<i-2);
  const recentL=pivots.filter(v=>v.type==='L'&&v.i>=i-55&&v.i<i-2);
  if(recentH.length>=2){
   const h1=recentH.at(-1),h0=recentH.at(-2);
   if(near(h1.price,h0.price,.0015)&&x.close<Math.min(h1.price,h0.price)&&x.close<p.close)add(i,'down','DOUBLE TOP CONFIRMED');
  }
  if(recentL.length>=2){
   const l1=recentL.at(-1),l0=recentL.at(-2);
   if(near(l1.price,l0.price,.0015)&&x.close>Math.max(l1.price,l0.price)&&x.close>p.close)add(i,'up','DOUBLE BOTTOM CONFIRMED');
  }
  // Head-and-shoulders / inverse: three alternating pivot shoulders with neckline break.
  const seq=pivots.filter(v=>v.i>=i-90&&v.i<i-2).slice(-5);
  if(seq.length===5&&seq[0].type==='H'&&seq[1].type==='L'&&seq[2].type==='H'&&seq[3].type==='L'&&seq[4].type==='H'){
   const [sh1,n1,head,n2,sh2]=seq;
   if(head.price>sh1.price*1.001&&head.price>sh2.price*1.001&&near(sh1.price,sh2.price,.006)&&x.close<Math.min(n1.price,n2.price))add(i,'down','HEAD & SHOULDERS BREAK');
  }
  if(seq.length===5&&seq[0].type==='L'&&seq[1].type==='H'&&seq[2].type==='L'&&seq[3].type==='H'&&seq[4].type==='L'){
   const [sh1,n1,head,n2,sh2]=seq;
   if(head.price<sh1.price*.999&&head.price<sh2.price*.999&&near(sh1.price,sh2.price,.006)&&x.close>Math.max(n1.price,n2.price))add(i,'up','INVERSE HEAD & SHOULDERS');
  }
  // Flag / pennant continuation after an impulse, followed by a range break.
  const impulse=values.slice(Math.max(0,i-14),i-6);
  const flag=values.slice(i-6,i);
  if(impulse.length>=6&&flag.length>=4){
   const impulseMove=impulse.at(-1).close-impulse[0].open;
   const flagMove=flag.at(-1).close-flag[0].open;
   const fhi=Math.max(...flag.map(z=>z.high)),flo=Math.min(...flag.map(z=>z.low));
   if(impulseMove>0&&impulseMove/Math.max(impulse[0].open,1)>.001&&Math.abs(flagMove)<Math.abs(impulseMove)*.55&&x.close>fhi)add(i,'up','BULL FLAG / PENNANT BREAK');
   else if(impulseMove<0&&Math.abs(impulseMove)/Math.max(impulse[0].open,1)>.001&&Math.abs(flagMove)<Math.abs(impulseMove)*.55&&x.close<flo)add(i,'down','BEAR FLAG / PENNANT BREAK');
  }
  // Triangle / wedge compression: contracting swing envelope then directional breakout.
  const comp=values.slice(i-12,i);
  const compHigh=Math.max(...comp.map(z=>z.high)),compLow=Math.min(...comp.map(z=>z.low));
  const early=comp.slice(0,6),late=comp.slice(6);
  const earlyRange=Math.max(...early.map(z=>z.high))-Math.min(...early.map(z=>z.low));
  const lateRange=Math.max(...late.map(z=>z.high))-Math.min(...late.map(z=>z.low));
  if(earlyRange>0&&lateRange<earlyRange*.72&&x.close>compHigh)add(i,'up','TRIANGLE / WEDGE UPSIDE BREAK');
  else if(earlyRange>0&&lateRange<earlyRange*.72&&x.close<compLow)add(i,'down','TRIANGLE / WEDGE DOWNSIDE BREAK');
  // RSI divergence from confirmed price pivots.
  const rs=rsi(values.slice(Math.max(0,i-35),i+1));
  if(rs.length>=8){
   const rsiAt=idx=>{const t=values[idx].time;let best=rs[0];for(const q of rs)if(Math.abs(q.time-t)<Math.abs(best.time-t))best=q;return best.value;};
   const lows2=pivots.filter(v=>v.type==='L'&&v.i>=i-35&&v.i<i-2).slice(-2);
   const highs2=pivots.filter(v=>v.type==='H'&&v.i>=i-35&&v.i<i-2).slice(-2);
   if(lows2.length===2&&lows2[1].price<lows2[0].price&&rsiAt(lows2[1].i)>rsiAt(lows2[0].i)+2&&x.close>p.close)add(i,'up','BULLISH RSI DIVERGENCE');
   if(highs2.length===2&&highs2[1].price>highs2[0].price&&rsiAt(highs2[1].i)<rsiAt(highs2[0].i)-2&&x.close<p.close)add(i,'down','BEARISH RSI DIVERGENCE');
  }
 }

 out.sort((a,b)=>a.index-b.index);
 return out;
}
function updateMarkers(){
 const signals=detectCandleSignals(candlesData),next=[];
 let previousDirection=null,lastSignalIndex=-99;
 for(const signal of signals){
  const direction=signal.direction;
  if(direction===previousDirection&&signal.index-lastSignalIndex<8)continue;
  const flipped=previousDirection!==null&&direction!==previousDirection;
  const activeSide=position&&['up','down'].includes(String(position.side).toLowerCase())?String(position.side).toLowerCase():null;
  const exitSide=flipped?previousDirection:(activeSide&&activeSide!==direction?activeSide:null);
  const prefix=exitSide?(exitSide==='up'?'SELL UP → ':'SELL DOWN → '):'';
  const action=flipped?'FLIP BUY '+direction.toUpperCase():'BUY '+direction.toUpperCase();
  const label=prefix+action+' · '+signal.name;
  next.push({
   time:signal.time,
   position:direction==='up'?'belowBar':'aboveBar',
   color:direction==='up'?'#35dda0':'#ff526b',
   shape:direction==='up'?'arrowUp':'arrowDown',
   text:label
  });
  if(signal.index===candlesData.length-1){
   const key=signal.time+'|'+direction+'|'+label;
   if(key!==lastFlashKey){
    lastFlashKey=key;
    if(exitSide){
     flashSignal(exitSide==='up'?'SELL UP':'SELL DOWN',direction,true);
     window.setTimeout(()=>flashSignal(action,direction,false),650);
    }else flashSignal(action,direction,false);
   }
  }
  previousDirection=direction;lastSignalIndex=signal.index;
 }
 if(position&&Number.isFinite(Number(position.entryAt))){
  next.push({time:Math.floor(Number(position.entryAt)/1000),position:position.side==='up'?'belowBar':'aboveBar',color:position.side==='up'?'#35dda0':'#ff6b7f',shape:position.side==='up'?'arrowUp':'arrowDown',text:position.side==='up'?'PRO SCALPER BUY UP':'PRO SCALPER BUY DOWN'});
 }
 if(position?.exit&&Number.isFinite(Number(position.exitAt)))next.push({time:Math.floor(Number(position.exitAt)/1000),position:'aboveBar',color:'#ffd166',shape:'circle',text:'PRO SCALPER EXIT'});
 next.sort((a,b)=>a.time-b.time);
 markers=next.slice(-24);
 candles.setMarkers(markers);
}
function mergeCandles(rows){
 let added=0;
 for(const row of rows||[]){
  const time=Math.floor(Number(row.candleCloseAt)/1000);
  const values=[row.open,row.high,row.low,row.close,row.volume].map(Number);
  if(!Number.isFinite(time)||!values.every(Number.isFinite)||values.slice(0,4).some(v=>v<=0)||values[1]<Math.max(values[0],values[3],values[2])||values[2]>Math.min(values[0],values[3]))continue;
  const bar={time,open:values[0],high:values[1],low:values[2],close:values[3],volume:Math.max(0,values[4])};
  const index=candlesData.findIndex(x=>x.time===time);
  if(index>=0)candlesData[index]=bar;else{candlesData.push(bar);added++;}
 }
 candlesData.sort((a,b)=>a.time-b.time);candlesData=candlesData.slice(-1800);
 if(added||candlesData.length){candles.setData(candlesData);renderIndicators();calculateLevels();chart.timeScale().scrollToRealTime();}
 return added;
}
async function poll(){
 if(pollBusy||document.hidden)return;pollBusy=true;
 try{
  const url='/.netlify/functions/tradingview-btc-feed?since='+lastCandleAt+'&limit=300';
  const response=await fetch(url,{cache:'no-store',credentials:'same-origin',headers:{'Accept':'application/json'}});
  if(!response.ok)throw Error('TradingView feed HTTP '+response.status);
  const data=await response.json(),latest=data.latest;
  const added=mergeCandles(data.candles||[]);
  if(candlesData.length)lastCandleAt=candlesData.at(-1).time*1000;
  if(latest&&Number.isFinite(latest.candleCloseAt)){
   const age=Math.max(0,Number(data.serverTime||Date.now())-latest.candleCloseAt);
   const delivery=Math.max(0,Number(latest.receivedAt||latest.candleCloseAt)-latest.candleCloseAt);
   if([latest.open,latest.high,latest.low,latest.close,latest.volume].every(Number.isFinite)&&latest.candleCloseAt>lastCandleAt){
    mergeCandles([latest]);lastCandleAt=latest.candleCloseAt;
   }
   if(![latest.open,latest.high,latest.low,latest.close,latest.volume].every(Number.isFinite)){
    setStatus('TRADINGVIEW ALERT LIVE · OHLC NEEDED');note.textContent='TradingView is reaching the webhook, but this alert has no OHLC candle fields yet. Update the TradingView Pine alert to the new OHLC payload.';
   }else if(age<=3000){
    setStatus('TRADINGVIEW LIVE · '+age+'ms OLD',true);
    note.textContent='CRYPTO:BTCUSD · 1-second candles · webhook delay '+delivery+'ms · '+candlesData.length+' candles cached · '+added+' new candle(s) this refresh.';
   }else{
    setStatus('TRADINGVIEW FEED STALE · '+age+'ms');
    note.textContent='Last confirmed TradingView candle is '+age+'ms old. Waiting for the next 1-second alert.';
   }
  }else{
   setStatus('WAITING FOR TRADINGVIEW 1S ALERT');
   note.textContent='Authenticated feed is reachable. Waiting for the first TradingView OHLC candle; no substitute price feed is used.';
  }
  if(Object.prototype.hasOwnProperty.call(data,'position'))position=data.position;updateMarkers();
  alerts.replaceChildren();
  const last=candlesData.at(-1);
  if(last)pill('BTCUSD '+last.close.toLocaleString('en-US',{maximumFractionDigits:2}),'#dcecff');
  if(latest)pill('TV '+latest.direction+' · BULL '+latest.bullScore+' / BEAR '+latest.bearScore,latest.direction==='UP'?'#50e6b4':latest.direction==='DOWN'?'#ff8091':'#ffd477');
  if(position)pill('PRO SCALPER '+String(position.side||'').toUpperCase()+' · '+position.ticker,'#50e6b4');
  if(!position)pill('PRO SCALPER · NO ACTIVE CALL');
 }catch(error){
  setStatus('TRADINGVIEW FEED ERROR · RETRYING');
  note.textContent=String(error?.message||error);
 }finally{pollBusy=false;pollTimer=setTimeout(poll,850);}
}
function mount(){
 try{
  chart=LightweightCharts.createChart(root,{width:Math.max(320,root.clientWidth||320),height:380,layout:{background:{color:'#071426'},textColor:'#b9cbe3'},grid:{vertLines:{color:'#1c2b40'},horzLines:{color:'#1c2b40'}},rightPriceScale:{borderColor:'#30415c'},timeScale:{timeVisible:true,secondsVisible:true,borderColor:'#30415c'},crosshair:{mode:0}});
  candles=chart.addCandlestickSeries({upColor:'#35dda0',downColor:'#ff6b7f',borderUpColor:'#35dda0',borderDownColor:'#ff6b7f',wickUpColor:'#35dda0',wickDownColor:'#ff6b7f'});
  ema9Series=chart.addLineSeries({color:'#ffd166',lineWidth:1,title:'EMA 9'});ema21Series=chart.addLineSeries({color:'#ff8a65',lineWidth:2,title:'EMA 21'});
  ema50Series=chart.addLineSeries({color:'#8b9cff',lineWidth:1,title:'EMA 50'});ema200Series=chart.addLineSeries({color:'#d58cff',lineWidth:2,title:'EMA 200'});
  vwapSeries=chart.addLineSeries({color:'#65d8ff',lineWidth:2,lineStyle:2,title:'VWAP'});
  volumeSeries=chart.addHistogramSeries({priceFormat:{type:'volume'},priceScaleId:'volume',lastValueVisible:false,priceLineVisible:false});
  chart.priceScale('volume').applyOptions({scaleMargins:{top:0.86,bottom:0},visible:false});
  rsiChart=LightweightCharts.createChart(indicatorRoot,{width:Math.max(320,indicatorRoot.clientWidth||320),height:145,layout:{background:{color:'#071426'},textColor:'#9fb5d4'},grid:{vertLines:{color:'#1c2b40'},horzLines:{color:'#1c2b40'}},rightPriceScale:{borderColor:'#30415c'},timeScale:{timeVisible:true,secondsVisible:true,borderColor:'#30415c'}});
  rsiSeries=rsiChart.addLineSeries({color:'#c084fc',lineWidth:2,title:'RSI 14',priceScaleId:'right'});
  rsiSeries.createPriceLine({price:70,color:'#ff8091',lineStyle:2,lineWidth:1,axisLabelVisible:true,title:'70'});
  rsiSeries.createPriceLine({price:30,color:'#50e6b4',lineStyle:2,lineWidth:1,axisLabelVisible:true,title:'30'});
  macdSeries=rsiChart.addLineSeries({color:'#65d8ff',lineWidth:1,title:'MACD histogram',priceScaleId:'macd'});
  rsiChart.priceScale('macd').applyOptions({visible:false,scaleMargins:{top:.15,bottom:.15}});
  if(typeof ResizeObserver!=='undefined'){
   new ResizeObserver(()=>{const w=root.clientWidth;if(w>0)chart.applyOptions({width:w});const iw=indicatorRoot.clientWidth;if(iw>0)rsiChart.applyOptions({width:iw});}).observe(root);
  }
  setStatus('CHART READY · AUTHENTICATING TRADINGVIEW FEED',true);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){clearTimeout(pollTimer);poll();}else clearTimeout(pollTimer);});
  poll();
 }catch(error){setStatus('CHART ERROR · '+(error?.message||String(error)));note.textContent='Chart initialization failed: '+String(error?.message||error);}
}
function loadLibrary(){
 if(window.LightweightCharts){mount();return;}
 setStatus('LOADING ADVANCED CHART');
 const next=()=>{if(libraryIndex>=libraries.length){setStatus('CHART LIBRARY BLOCKED');note.textContent='Allow the chart library CDN and refresh.';return;}
  const script=document.createElement('script');script.src=libraries[libraryIndex++];script.onload=()=>window.LightweightCharts?mount():next();script.onerror=next;document.head.append(script);
 };next();
}
loadLibrary();
})();