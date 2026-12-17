(()=>{'use strict';
const root=document.getElementById('proScalperChart');
if(!root)return;
const status=document.getElementById('proScalperChartStatus');
const note=document.getElementById('proScalperChartNote');
const libraries=[
 'https://cdn.jsdelivr.net/npm/lightweight-charts@4.2.2/dist/lightweight-charts.standalone.production.js',
 'https://unpkg.com/lightweight-charts@4.2.2/dist/lightweight-charts.standalone.production.js'
];
let chart,candles,emaFast,emaSlow,vwapLine,volumeSeries,socket,currentBar=null,bars=[],markers=[],seen=new Set(),retryTimer=null,pollBusy=false,libraryIndex=0,mounted=false;
let ema9=null,ema21=null,cumPV=0,cumVol=0,lastAlertAt=new Map(),lastClose=null,lastPivotCalc=0,supportLine=null,resistanceLine=null,lastPriceAt=0;
const maxBars=1800,alertRows=[];
const controls=document.createElement('div'),alerts=document.createElement('div');
controls.style.cssText='display:flex;gap:7px;flex-wrap:wrap;margin:8px 0';
alerts.style.cssText='display:grid;gap:5px;margin:8px 0;font-size:12px';
const toggles={ema:true,vwap:true,levels:true,volume:true,alerts:true};
for(const [key,label] of [['ema','EMA 9/21'],['vwap','VWAP'],['levels','SUPPORT / RESISTANCE'],['volume','VOLUME'],['alerts','ALERTS ON']]){
 const button=document.createElement('button');button.type='button';button.textContent=label;
 button.style.cssText='border:1px solid #45617f;border-radius:18px;padding:7px 10px;background:#10233b;color:#dcecff;font-size:11px;font-weight:800';
 button.addEventListener('click',()=>{toggles[key]=!toggles[key];button.style.opacity=toggles[key]?'1':'.45';if(key==='alerts')button.textContent=toggles.alerts?'ALERTS ON':'ALERTS OFF';applyVisibility();});
 controls.append(button);
}
root.before(controls);root.after(alerts);
function setStatus(value,good=false){if(status){status.textContent=value;status.style.color=good?'#50e6b4':'#ffd477';}}
function logAlert(message,kind='info',key=kind){
 if(!toggles.alerts)return;const now=Date.now(),previous=lastAlertAt.get(key)||0;if(now-previous<20000)return;lastAlertAt.set(key,now);
 const row=document.createElement('div');row.textContent=new Date(now).toLocaleTimeString()+' · '+message;
 row.style.cssText='padding:6px 9px;border-left:3px solid '+(kind==='up'?'#35dda0':kind==='down'?'#ff6b7f':'#ffd477')+';background:#10233b;color:#e8f2ff;border-radius:5px';
 alerts.prepend(row);alertRows.push(row);while(alertRows.length>6)alertRows.shift().remove();
}
function applyVisibility(){
 if(!chart)return;emaFast.applyOptions({visible:toggles.ema});emaSlow.applyOptions({visible:toggles.ema});
 vwapLine.applyOptions({visible:toggles.vwap});volumeSeries.applyOptions({visible:toggles.volume});
 if(supportLine)supportLine.applyOptions({lineVisible:toggles.levels});if(resistanceLine)resistanceLine.applyOptions({lineVisible:toggles.levels});
}
function calcLevels(){
 if(bars.length<20)return;const sample=bars.slice(-300),highs=[],lows=[];
 for(let i=2;i<sample.length-2;i++){const x=sample[i];
  if(x.high>sample[i-1].high&&x.high>sample[i-2].high&&x.high>=sample[i+1].high&&x.high>=sample[i+2].high)highs.push(x.high);
  if(x.low<sample[i-1].low&&x.low<sample[i-2].low&&x.low<=sample[i+1].low&&x.low<=sample[i+2].low)lows.push(x.low);
 }
 const price=sample[sample.length-1].close;
 const resistance=highs.filter(x=>x>price).sort((a,b)=>a-b)[0]??highs.sort((a,b)=>Math.abs(a-price)-Math.abs(b-price))[0];
 const support=lows.filter(x=>x<price).sort((a,b)=>b-a)[0]??lows.sort((a,b)=>Math.abs(a-price)-Math.abs(b-price))[0];
 if(Number.isFinite(support)){if(supportLine)candles.removePriceLine(supportLine);supportLine=candles.createPriceLine({price:support,color:'#35dda0',lineWidth:2,lineStyle:2,axisLabelVisible:true,title:'SUPPORT'});}
 if(Number.isFinite(resistance)){if(resistanceLine)candles.removePriceLine(resistanceLine);resistanceLine=candles.createPriceLine({price:resistance,color:'#ff8a8a',lineWidth:2,lineStyle:2,axisLabelVisible:true,title:'RESISTANCE'});}
 applyVisibility();
}
function addTick(raw){
 const timeValue=raw.time||raw.timestamp||new Date().toISOString();
 const time=Math.floor((typeof timeValue==='number'?timeValue:Date.parse(timeValue)/1000));
 const price=Number(raw.price),size=Math.max(0,Number(raw.size??raw.last_size??0));
 if(!Number.isFinite(time)||!Number.isFinite(price)||price<=0)return;
 lastPriceAt=Date.now();
 if(!currentBar||currentBar.time!==time){
  if(currentBar){
   bars.push(currentBar);if(bars.length>maxBars)bars=bars.slice(-maxBars);
   candles.update(currentBar);volumeSeries.update({time:currentBar.time,value:currentBar.volume,color:currentBar.close>=currentBar.open?'#237b62':'#9d4557'});
   const close=currentBar.close;ema9=ema9===null?close:close*(2/10)+ema9*(1-2/10);ema21=ema21===null?close:close*(2/22)+ema21*(1-2/22);
   cumPV+=((currentBar.high+currentBar.low+currentBar.close)/3)*currentBar.volume;cumVol+=currentBar.volume;
   emaFast.update({time:currentBar.time,value:ema9});emaSlow.update({time:currentBar.time,value:ema21});vwapLine.update({time:currentBar.time,value:cumVol?cumPV/cumVol:close});
   if(bars.length-lastPivotCalc>=15){lastPivotCalc=bars.length;calcLevels();}
   if(lastClose!==null){
    if(lastClose<=ema21&&close>ema21)logAlert('BTC crossed ABOVE EMA 21 · bullish momentum','up','ema21-up');
    if(lastClose>=ema21&&close<ema21)logAlert('BTC crossed BELOW EMA 21 · bearish momentum','down','ema21-down');
    if(supportLine&&lastClose>supportLine.options().price&&close<=supportLine.options().price)logAlert('BTC broke BELOW support','down','support-break');
    if(resistanceLine&&lastClose<resistanceLine.options().price&&close>=resistanceLine.options().price)logAlert('BTC broke ABOVE resistance','up','resistance-break');
   }lastClose=close;
  }
  currentBar={time,open:price,high:price,low:price,close:price,volume:size};
 }else{currentBar.high=Math.max(currentBar.high,price);currentBar.low=Math.min(currentBar.low,price);currentBar.close=price;currentBar.volume+=size;}
 candles.update(currentBar);
 if(status&&status.textContent.includes('LIVE'))note.textContent='Live BTC-USD ticker updates · candles aggregate into one-second bars. '+bars.length+' completed seconds loaded.';
}
function connect(){
 if(document.hidden||!mounted)return;try{
  socket=new WebSocket('wss://ws-feed.exchange.coinbase.com');
  socket.addEventListener('open',()=>{socket.send(JSON.stringify({type:'subscribe',product_ids:['BTC-USD'],channels:['ticker','heartbeat']}));setStatus('COINBASE CONNECTED · WAITING FOR BTC TICKS',true);});
  socket.addEventListener('message',event=>{let data;try{data=JSON.parse(event.data)}catch{return;}
   if(data.type==='ticker'&&data.product_id==='BTC-USD')addTick({time:data.time,price:data.price,size:data.last_size});
   else if(data.type==='match'&&data.product_id==='BTC-USD')addTick(data);
   else if(data.type==='heartbeat'&&data.product_id==='BTC-USD'&&Date.now()-lastPriceAt>5000)setStatus('FEED CONNECTED · WAITING FOR PRICE UPDATE',true);
  });
  socket.addEventListener('error',()=>setStatus('COINBASE FEED ERROR · RETRYING'));
  socket.addEventListener('close',()=>{setStatus('FEED DISCONNECTED · RECONNECTING');clearTimeout(retryTimer);retryTimer=setTimeout(connect,2500);});
 }catch(error){setStatus('FEED START ERROR · '+error.message);retryTimer=setTimeout(connect,3000);}
}
async function syncConfirmedBuys(){
 if(pollBusy||document.hidden)return;pollBusy=true;
 try{const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{cache:'no-store',credentials:'same-origin'});
  if(!response.ok)throw Error('Kalshi fill verification HTTP '+response.status);const data=await response.json(),view=data.tradeView;
  if(view?.status!=='VERIFIED')throw Error(view?.reason||'Kalshi account snapshot unavailable');let added=0;
  for(const trade of(view.history||[])){const at=Number(trade.entryAt),ticker=trade.ticker,side=trade.side;
   if(!Number.isFinite(at)||at<=0||!ticker||!['up','down'].includes(side))continue;const key=ticker+'|'+side+'|'+at;if(seen.has(key))continue;seen.add(key);
   markers.push({time:Math.floor(at/1000),position:'belowBar',color:'#50e6b4',shape:'arrowUp',text:'BUY '+side.toUpperCase()});added++;}
  markers.sort((a,b)=>a.time-b.time);markers=markers.slice(-100);candles.setMarkers(markers);
  note.textContent=markers.length+' confirmed Kalshi buy fill marker(s) loaded · '+(added?'new fill confirmed':'no new fills')+'. Unfilled signals are not marked.';
 }catch(error){note.textContent='BUY markers need a fresh Kalshi account snapshot: '+error.message;}
 finally{pollBusy=false;}
}
function mount(){
 try{
  chart=LightweightCharts.createChart(root,{width:Math.max(320,root.clientWidth||root.parentElement?.clientWidth||320),height:360,layout:{background:{color:'#071426'},textColor:'#b9cbe3'},grid:{vertLines:{color:'#1c2b40'},horzLines:{color:'#1c2b40'}},rightPriceScale:{borderColor:'#30415c'},timeScale:{timeVisible:true,secondsVisible:true,borderColor:'#30415c'},crosshair:{mode:0}});
  candles=chart.addCandlestickSeries({upColor:'#35dda0',downColor:'#ff6b7f',borderUpColor:'#35dda0',borderDownColor:'#ff6b7f',wickUpColor:'#35dda0',wickDownColor:'#ff6b7f'});
  emaFast=chart.addLineSeries({color:'#ffd166',lineWidth:2,title:'EMA 9'});emaSlow=chart.addLineSeries({color:'#ff8a65',lineWidth:2,title:'EMA 21'});
  vwapLine=chart.addLineSeries({color:'#65d8ff',lineWidth:2,lineStyle:2,title:'VWAP'});
  volumeSeries=chart.addHistogramSeries({priceFormat:{type:'volume'},priceScaleId:'volume',lastValueVisible:false,priceLineVisible:false});
  chart.priceScale('volume').applyOptions({scaleMargins:{top:0.86,bottom:0},visible:false});
  if(typeof ResizeObserver!=='undefined')new ResizeObserver(()=>{const w=root.clientWidth;if(w>0)chart.applyOptions({width:w});}).observe(root);
  mounted=true;setStatus('CHART READY · CONNECTING TO BTC',true);connect();syncConfirmedBuys();setInterval(syncConfirmedBuys,5000);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)socket?.close();else connect();});
 }catch(error){setStatus('CHART ERROR · '+(error?.message||String(error)));note.textContent='Chart initialization failed. Refresh after the fix is deployed.';console.error('Pro Scalper chart initialization failed',error);}
}
function loadLibrary(){
 if(window.LightweightCharts){mount();return;}
 setStatus('LOADING CHART LIBRARY');
 const tryNext=()=>{if(libraryIndex>=libraries.length){setStatus('CHART LIBRARY BLOCKED · CHECK NETWORK');note.textContent='Could not load the chart renderer from either CDN. Allow cdn.jsdelivr.net and unpkg.com, then refresh.';return;}
  const script=document.createElement('script');script.src=libraries[libraryIndex++];script.onload=()=>{if(window.LightweightCharts)mount();else tryNext();};script.onerror=tryNext;document.head.append(script);
 };tryNext();
}
loadLibrary();
})();