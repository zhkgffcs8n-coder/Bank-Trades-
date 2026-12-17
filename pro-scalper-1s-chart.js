(()=>{'use strict';
const root=document.getElementById('proScalperChart');
if(!root)return;
const status=document.getElementById('proScalperChartStatus');
const note=document.getElementById('proScalperChartNote');
const library='https://unpkg.com/lightweight-charts@4.2.2/dist/lightweight-charts.standalone.production.js';
let chart,series,socket,currentBar=null,bars=[],markers=[],seen=new Set(),retryTimer=null,pollBusy=false;
const maxBars=1800;
function setStatus(value,good=false){status.textContent=value;status.style.color=good?'#50e6b4':'#ffd477';}
function addTrade(message){
 const time=Math.floor(Date.parse(message.time)/1000);
 const price=Number(message.price),size=Number(message.size||0);
 if(!Number.isFinite(time)||!Number.isFinite(price)||price<=0)return;
 const bucket=time;
 if(!currentBar||currentBar.time!==bucket){
  if(currentBar){bars.push(currentBar);if(bars.length>maxBars)bars=bars.slice(-maxBars);series.update(currentBar);}
  currentBar={time:bucket,open:price,high:price,low:price,close:price,volume:size};
 }else{
  currentBar.high=Math.max(currentBar.high,price);currentBar.low=Math.min(currentBar.low,price);currentBar.close=price;currentBar.volume+=size;
 }
 series.update(currentBar);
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
   const markerTime=Math.floor(at/1000);
   markers.push({time:markerTime,position:'belowBar',color:'#50e6b4',shape:'arrowUp',text:'BUY '+side.toUpperCase()});
   added++;
  }
  markers.sort((a,b)=>a.time-b.time);markers=markers.slice(-100);
  series.setMarkers(markers);
  note.textContent=markers.length+' confirmed Kalshi buy fill marker(s) loaded · '+(added?'new fill confirmed':'no new fills')+'. Unfilled signals are not marked.';
 }catch(error){note.textContent='BUY markers require a fresh, complete Kalshi account snapshot: '+error.message;}
 finally{pollBusy=false;}
}
function mount(){
 chart=LightweightCharts.createChart(root,{width:root.clientWidth,height:340,layout:{background:{color:'#071426'},textColor:'#b9cbe3'},grid:{vertLines:{color:'#1c2b40'},horzLines:{color:'#1c2b40'}},rightPriceScale:{borderColor:'#30415c'},timeScale:{timeVisible:true,secondsVisible:true,borderColor:'#30415c'},crosshair:{mode:0}});
 series=chart.addCandlestickSeries({upColor:'#35dda0',downColor:'#ff6b7f',borderUpColor:'#35dda0',borderDownColor:'#ff6b7f',wickUpColor:'#35dda0',wickDownColor:'#ff6b7f'});
 new ResizeObserver(()=>chart.applyOptions({width:root.clientWidth})).observe(root);
 connect();syncConfirmedBuys();setInterval(syncConfirmedBuys,5000);
 document.addEventListener('visibilitychange',()=>{if(document.hidden){socket?.close();}else{connect();syncConfirmedBuys();}});
}
function loadLibrary(){
 if(window.LightweightCharts){mount();return;}
 const script=document.createElement('script');script.src=library;script.onload=mount;script.onerror=()=>setStatus('TRADINGVIEW CHART LIBRARY FAILED TO LOAD');document.head.append(script);
}
loadLibrary();
})();