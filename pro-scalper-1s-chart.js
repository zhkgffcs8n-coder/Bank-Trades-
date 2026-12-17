(()=>{'use strict';
const root=document.getElementById('proScalperChart');
if(!root)return;
const status=document.getElementById('proScalperChartStatus');
const note=document.getElementById('proScalperChartNote');
const library='https://unpkg.com/lightweight-charts@4.2.2/dist/lightweight-charts.standalone.production.js';
let chart,candles,emaFast,emaSlow,vwapLine,volumeSeries,socket,currentBar=null,bars=[],markers=[],seen=new Set(),retryTimer=null,pollBusy=false;
let ema9=null,ema21=null,cumPV=0,cumVol=0,lastAlertAt=new Map(),lastClose=null,lastPivotCalc=0,supportLine=null,resistanceLine=null;
const maxBars=1800, alertRows=[];
const controls=document.createElement('div');
controls.style.cssText='display:flex;gap:7px;flex-wrap:wrap;margin:8px 0';
const alerts=document.createElement('div');
alerts.style.cssText='display:grid;gap:5px;margin:8px 0;font-size:12px';
const toggles={ema:true,vwap:true,levels:true,volume:true,alerts:true};
const buttons={};
for(const [key,label] of [['ema','EMA 9/21'],['vwap','VWAP'],['levels','SUPPORT / RESISTANCE'],['volume','VOLUME'],['alerts','ALERTS ON']]){
 const button=document.createElement('button');button.type='button';button.textContent=label;
 button.style.cssText='border:1px solid #45617f;border-radius:18px;padding:7px 10px;background:#10233b;color:#dcecff;font-size:11px;font-weight:800';
 button.addEventListener('click',()=>{toggles[key]=!toggles[key];button.style.opacity=toggles[key]?'1':'.45';if(key==='alerts')button.textContent=toggles.alerts?'ALERTS ON':'ALERTS OFF';applyVisibility();});
 controls.append(button);buttons[key]=button;
}
root.before(controls);root.after(alerts);
function setStatus(value,good=false){status.textContent=value;status.style.color=good?'#50e6b4':'#ffd477';}
function logAlert(message,kind='info',key=kind){
 if(!toggles.alerts)return;
 const now=Date.now(),previous=lastAlertAt.get(key)||0;
 if(now-previous<20000)return;
 lastAlertAt.set(key,now);
 const row=document.createElement('div');
 row.textContent=new Date(now).toLocaleTimeString()+' · '+message;
 row.style.cssText='padding:6px 9px;border-left:3px solid '+(kind==='up'?'#35dda0':kind==='down'?'#ff6b7f':'#ffd477')+';background:#10233b;color:#e8f2ff;border-radius:5px';
 alerts.prepend(row);alertRows.push(row);
 while(alertRows.length>6)alertRows.shift().remove();
}
function applyVisibility(){
 if(!chart)return;
 emaFast.applyOptions({visible:toggles.ema});emaSlow.applyOptions({visible:toggles.ema});
 vwapLine.applyOptions({visible:toggles.vwap});volumeSeries.applyOptions({visible:toggles.volume});
 if(supportLine)supportLine.applyOptions({lineVisible:toggles.levels});
 if(resistanceLine)resistanceLine.applyOptions({lineVisible:toggles.levels});
}
function calcLevels(){
 if(bars.length<20)return;
 const sample=bars.slice(-300),highs=[],lows=[];
 for(let i=2;i<sample.length-2;i++){
  const x=sample[i];
  if(x.high>sample[i-1].high&&x.high>sample[i-2].high&&x.high>=sample[i+1].high&&x.high>=sample[i+2].high)highs.push(x.high);
  if(x.low<sample[i-1].low&&x.low<sample[i-2].low&&x.low<=sample[i+1].low&&x.low<=sample[i+2].low)lows.push(x.low);
 }
 const price=sample[sample.length-1].close;
 const resistance=highs.filter(x=>x>price).sort((a,b)=>a-b)[0]??highs.sort((a,b)=>Math.abs(a-price)-Math.abs(b-price))[0];
 const support=lows.filter(x=>x<price).sort((a,b)=>b-a)[0]??lows.sort((a,b)=>Math.abs(a-price)-Math.abs(b-price))[0];
 if(Number.isFinite(support)){
  if(supportLine) candles.removePriceLine(supportLine);
  supportLine=candles.createPriceLine({price:support,color:'#35dda0',lineWidth:2,lineStyle:2,axisLabelVisible:true,title:'SUPPORT'});
 }
 if(Number.isFinite(resistance)){
  if(resistanceLine)candles.removePriceLine(resistanceLine);
  resistanceLine=candles.createPriceLine({price:resistance,color:'#ff8a8a',lineWidth:2,lineStyle:2,axisLabelVisible:true,title:'RESISTANCE'});
 }
 applyVisibility();
}
function addTrade(message){
 const time=Math.floor(Date.parse(message.time)/1000),price=Number(message.price),size=Number(message.size||0);
 if(!Number.isFinite(time)||!Number.isFinite(price)||price<=0)return;
 if(!currentBar||currentBar.time!==time){
  if(currentBar){
   bars.push(currentBar);if(bars.length>maxBars)bars=bars.slice(-maxBars);
   candles.update(currentBar);volumeSeries.update({time:currentBar.time,value:currentBar.volume,color:currentBar.close>=currentBar.open?'#237b62':'#9d4557'});
   const close=currentBar.close;
   ema9=ema9===null?close:(close*(2/10)+ema9*(1-2/10));
   ema21=ema21===null?close:(close*(2/22)+ema21*(1-2/22));
   cumPV+=((currentBar.high+currentBar.low+currentBar.close)/3)*currentBar.volume;cumVol+=currentBar.volume;
   const vwap=cumVol?cumPV/cumVol:close;
   emaFast.update({time:currentBar.time,value:ema9});emaSlow.update({time:currentBar.time,value:ema21});vwapLine.update({time:currentBar.time,value:vwap});
   if(bars.length-lastPivotCalc>=15){lastPivotCalc=bars.length;calcLevels();}
   if(lastClose!==null){
    if(lastClose<=ema21&&close>ema21)logAlert('BTC crossed ABOVE EMA 21 · bullish momentum','up','ema21-up');
    if(lastClose>=ema21&&close<ema21)logAlert('BTC crossed BELOW EMA 21 · bearish momentum','down','ema21-down');
    if(supportLine&&lastClose>supportLine.options().price&&close<=supportLine.options().price)logAlert('BTC broke BELOW support','down','support-break');
    if(resistanceLine&&lastClose<resistanceLine.options().price&&close>=resistanceLine.options().price)logAlert('BTC broke ABOVE resistance','up','resistance-break');
   }
   lastClose=close;
  }
  currentBar={time,open:price,high:price,low:price,close:price,volume:size};
 }else{
  currentBar.high=Math.max(currentBar.high,price);currentBar.low=Math.min(currentBar.low,price);currentBar.close=price;currentBar.volume+=size;
 }
 candles.update(currentBar);
}
function connect(){
 if(document.hidden)return;
 try{
  socket=new WebSocket('wss://ws-feed.exchange.coinbase.com');
  socket.addEventListener('open',()=>{socket.send(JSON.stringify({type:'subscribe',product_ids:['BTC-USD'],channels:['matches']}));setStatus('COINBASE LIVE · 1S',true);});
  socket.addEventListener('message',event=>{let data;try{data=JSON.parse(event.data)}catch{return;}if(data.type==='match'&&data.product_id==='BTC-USD')addTrade(data);});
  socket.addEventListener('error',()=>setStatus('LIVE FEED ERROR · RECONNECTING'));
  socket.addEventListener('close',()=>{setStatus('FEED DISCONNECTED · RECONNECTING');clearTimeout(retryTimer);retryTimer=setTimeout(connect,2000);});
 }catch{setStatus('FEED UNAVAILABLE');retryTimer=setTimeout(connect,3000);}
}
async function syncConfirmedBuys(){
 if(pollBusy||document.hidden)return;pollBusy=true;
 try{
  const response=await fetch('/.netlify/functions/netlify-auto-trader-control',{cache:'no-store',credentials:'same-origin'});
  if(!response.ok)throw Error('Kalshi fill verification HTTP '+response.status);
  const data=await response.json(),view=data.tradeView;
  if(view?.status!=='VERIFIED')throw Error(view?.reason||'Kalshi account snapshot unavailable');
  let added=0;
  for(const trade of (view.history||[])){
   const at=Number(trade.entryAt),ticker=trade.ticker,side=trade.side;
   if(!Number.isFinite(at)||at<=0||!ticker||!['up','down'].includes(side))continue;
   const key=ticker+'|'+side+'|'+at;if(seen.has(key))continue;seen.add(key);
   markers.push({time:Math.floor(at/1000),position:'belowBar',color:'#50e6b4',shape:'arrowUp',text:'BUY '+side.toUpperCase()});added++;
  }
  markers.sort((a,b)=>a.time-b.time);markers=markers.slice(-100);candles.setMarkers(markers);
  note.textContent=markers.length+' confirmed Kalshi buy fill marker(s) loaded · '+(added?'new fill confirmed':'no new fills')+'. Unfilled signals are not marked.';
 }catch(error){note.textContent='BUY markers require a fresh, complete Kalshi account snapshot: '+error.message;}
 finally{pollBusy=false;}
}
function mount(){
 chart=LightweightCharts.createChart(root,{width:root.clientWidth,height:360,layout:{background:{color:'#071426'},textColor:'#b9cbe3'},grid:{vertLines:{color:'#1c2b40'},horzLines:{color:'#1c2b40'}},rightPriceScale:{borderColor:'#30415c'},timeScale:{timeVisible:true,secondsVisible:true,borderColor:'#30415c'},crosshair:{mode:0}});
 candles=chart.addCandlestickSeries({upColor:'#35dda0',downColor:'#ff6b7f',borderUpColor:'#35dda0',borderDownColor:'#ff6b7f',wickUpColor:'#35dda0',wickDownColor:'#ff6b7f'});
 emaFast=chart.addLineSeries({color:'#ffd166',lineWidth:2,title:'EMA 9'});emaSlow=chart.addLineSeries({color:'#ff8a65',lineWidth:2,title:'EMA 21'});
 vwapLine=chart.addLineSeries({color:'#65d8ff',lineWidth:2,lineStyle:2,title:'VWAP'});
 volumeSeries=chart.addHistogramSeries({priceFormat:{type:'volume'},priceScaleId:'volume',lastValueVisible:false,priceLineVisible:false});
 chart.priceScale('volume').applyOptions({scaleMargins:{top:0.86,bottom:0},visible:false});
 new ResizeObserver(()=>chart.applyOptions({width:root.clientWidth})).observe(root);
 applyVisibility();connect();syncConfirmedBuys();setInterval(syncConfirmedBuys,5000);
 document.addEventListener('visibilitychange',()=>{if(document.hidden){socket?.close();}else{connect();syncConfirmedBuys();}});
}
function loadLibrary(){if(window.LightweightCharts){mount();return;}const script=document.createElement('script');script.src=library;script.onload=mount;script.onerror=()=>setStatus('CHART LIBRARY FAILED TO LOAD');document.head.append(script);}
loadLibrary();
})();