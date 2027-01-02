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
let activeMarket={kind:'crypto',asset:'BTC'},commodityTicker=null,commodityDiscoveryAt=0;
const oneSecondBars=new Map();
const cryptoProducts=['BTC','ETH','SOL','XRP','DOGE','BNB','HYPE','ZEC'];
let spotSocket=null,spotReconnectTimer=null;
function publishOneSecondSpot(){
 window.__BANK_TRADES_COIN_1S__=Object.fromEntries([...oneSecondBars].map(([asset,state])=>[asset,{
  source:'Coinbase Advanced Trade market_trades',lastTradeAt:state.lastTradeAt,
  candles:state.bars.slice(-1800).map(x=>({...x}))
 }]));
}
function connectOneSecondSpot(){
 if(document.hidden||spotSocket?.readyState<=1)return;
 try{
  spotSocket=new WebSocket('wss://advanced-trade-ws.coinbase.com');
  spotSocket.onopen=()=>spotSocket.send(JSON.stringify({type:'subscribe',channel:'market_trades',product_ids:cryptoProducts.map(x=>x+'-USD')}));
  spotSocket.onmessage=({data})=>{
   let message;try{message=JSON.parse(data)}catch{return}
   if(message.channel!=='market_trades')return;
   for(const event of message.events||[]){
    if(event.type!=='update')continue;
    for(const trade of event.trades||[]){
     const asset=String(trade.product_id||'').replace(/-USD$/,'');
     const time=Date.parse(trade.time),price=Number(trade.price),size=Number(trade.size);
     if(!cryptoProducts.includes(asset)||!Number.isFinite(time)||!Number.isFinite(price)||price<=0||!Number.isFinite(size)||size<=0||time>Date.now()+2000||Date.now()-time>5000)continue;
     let state=oneSecondBars.get(asset);if(!state){state={bars:[],lastTradeAt:0};oneSecondBars.set(asset,state);}
     const second=Math.floor(time/1000);
     let bar=state.bars.at(-1);
     if(!bar||bar.time!==second){bar={time:second,open:price,high:price,low:price,close:price,volume:0};state.bars.push(bar);}
     else{bar.high=Math.max(bar.high,price);bar.low=Math.min(bar.low,price);bar.close=price;}
     bar.volume+=size;state.lastTradeAt=Math.max(state.lastTradeAt,time);
     if(state.bars.length>1800)state.bars.splice(0,state.bars.length-1800);
    }
   }
   publishOneSecondSpot();
  };
  spotSocket.onclose=()=>{spotSocket=null;if(!document.hidden)spotReconnectTimer=setTimeout(connectOneSecondSpot,1200);};
  spotSocket.onerror=()=>{try{spotSocket?.close()}catch{}};
 }catch{spotReconnectTimer=setTimeout(connectOneSecondSpot,2500);}
}
connectOneSecondSpot();
document.addEventListener('visibilitychange',()=>{if(document.hidden){clearTimeout(spotReconnectTimer);spotSocket?.close();}else connectOneSecondSpot();});

const lines={support:null,resistance:null,target1:null,target2:null,stop:null};
const toggles={ema9:true,ema21:true,ema50:false,ema200:false,vwap:true,volume:true,levels:true,targets:true,rsi:true,macd:false};
const controls=document.createElement('div');
const alerts=document.createElement('div');
const indicatorRoot=document.createElement('div');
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
  const officialBtc=activeMarket.kind==='crypto'&&activeMarket.asset==='BTC';
  const prefix=officialBtc&&exitSide?(exitSide==='up'?'SELL UP → ':'SELL DOWN → '):'';
  const action=officialBtc?(flipped?'FLIP BUY '+direction.toUpperCase():'BUY '+direction.toUpperCase()):'PATTERN '+direction.toUpperCase();
  next.push({
   time:signal.time,
   position:direction==='up'?'belowBar':'aboveBar',
   color:direction==='up'?'#35dda0':'#ff6b7f',
   shape:direction==='up'?'arrowUp':'arrowDown',
   text:prefix+action+' · '+signal.name
  });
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
async function fetchCommodityTicker(asset){
 const response=await fetch('/api/data?mode=commodities',{cache:'no-store'});
 if(!response.ok)throw Error('Commodity discovery HTTP '+response.status);
 const data=await response.json();
 const markets=(data.events||[]).filter(x=>x.commodity===asset).flatMap(x=>(x.markets||[]).map(m=>({...m,eventTitle:x.title})));
 markets.sort((a,b)=>Date.parse(a.close_time||a.expiration_time||'')-Date.parse(b.close_time||b.expiration_time||''));
 const found=markets.find(m=>typeof m.ticker==='string'&&/^[A-Z0-9-]{6,100}$/.test(m.ticker));
 if(!found)throw Error('No open '+asset+' Kalshi contract found in the current discovery scan');
 return found.ticker;
}
function clearMarketChart(){
 candlesData=[];lastCandleAt=0;position=null;commodityTicker=null;commodityDiscoveryAt=0;
 candles?.setData([]);ema9Series?.setData([]);ema21Series?.setData([]);ema50Series?.setData([]);ema200Series?.setData([]);
 vwapSeries?.setData([]);volumeSeries?.setData([]);rsiSeries?.setData([]);macdSeries?.setData([]);
 for(const key of Object.keys(lines)){if(lines[key])candles?.removePriceLine(lines[key]);lines[key]=null;}
 candles?.setMarkers([]);
}
function selectChartMarket(detail){
 if(!detail||!['crypto','commodity'].includes(detail.kind))return;
 const asset=String(detail.asset||'').toUpperCase();
 if(detail.kind==='crypto'&&!/^(BTC|ETH|SOL|XRP|DOGE|BNB|HYPE|ZEC)$/.test(asset))return;
 if(detail.kind==='commodity'&&!/^(GOLD|SILVER|PLATINUM|PALLADIUM|COPPER|OIL|NATURAL GAS)$/.test(asset))return;
 if(activeMarket.kind===detail.kind&&activeMarket.asset===asset)return;
 activeMarket={kind:detail.kind,asset};clearTimeout(pollTimer);clearMarketChart();
 const title=document.querySelector('#proScalperOneSecondChart h2');
 const description=document.querySelector('#proScalperOneSecondChart .premium-foot');
 if(description)description.textContent=detail.kind==='crypto'&&asset==='BTC'
  ?'TradingView CRYPTO:BTCUSD one-second OHLC candles. BUY UP/DOWN markers come only from the official BTC Pro Scalper call; chart indicators never create trades.'
  :detail.kind==='crypto'
   ?'Coinbase '+asset+'-USD live 1-second trade candles. Spot momentum is secondary confirmation for Coin Crosser; Kalshi bids remain the executable contract prices.'
   :'Kalshi '+asset+' YES-bid contract candles. This is a binary contract price chart, not the underlying commodity spot price and not an official Pro Scalper call.';
 if(title)title.textContent=detail.kind==='crypto'&&asset==='BTC'?'PRO SCALPER · BTCUSD 1-SECOND':detail.kind==='crypto'?asset+' · 1-MIN SPOT CHART':asset+' · KALSHI CONTRACT CHART';
 if(chart)chart.applyOptions({timeScale:{timeVisible:true,secondsVisible:detail.kind==='crypto'&&asset==='BTC'}});
 if(detail.kind==='crypto'&&asset==='BTC'){
  setStatus('AUTHENTICATING BTC TRADINGVIEW 1S FEED');
  note.textContent='BTC official Pro Scalper chart restored. TradingView CRYPTO:BTCUSD 1-second feed remains unchanged.';
 }else if(detail.kind==='crypto'){
  setStatus('LOADING '+asset+' SPOT CANDLES');
  note.textContent='Coinbase '+asset+'-USD completed 1-minute candles. This is a chart feed, not a new official Pro Scalper signal source.';
 }else{
  setStatus('LOADING '+asset+' CONTRACT DATA');
  note.textContent='Kalshi YES-bid contract candles · research chart only. Commodity selection does not change or create official Pro Scalper calls.';
 }
 poll();
}
window.addEventListener('banktrades:chart-market-select',event=>selectChartMarket(event.detail));
async function poll(){
 if(pollBusy||document.hidden)return;pollBusy=true;
 let nextDelay=850;
 try{
  if(activeMarket.kind==='crypto'&&activeMarket.asset==='BTC'){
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
     setStatus('TRADINGVIEW FEED STALE · '+age+'ms');note.textContent='Last confirmed TradingView candle is '+age+'ms old. Waiting for the next 1-second alert.';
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
  }else if(activeMarket.kind==='crypto'){
   nextDelay=850;
   const state=oneSecondBars.get(activeMarket.asset),age=state?Date.now()-state.lastTradeAt:Infinity;
   if(!state||state.bars.length<5||age>2500)throw Error(activeMarket.asset+' 1-second Coinbase trade stream is not fresh');
   const rows=state.bars.map(x=>({candleCloseAt:(x.time+1)*1000,open:x.open,high:x.high,low:x.low,close:x.close,volume:x.volume}));
   mergeCandles(rows);lastCandleAt=(candlesData.at(-1)?.time||0)*1000;updateMarkers();
   setStatus(activeMarket.asset+' · 1S SPOT LIVE · '+age+'ms',true);
   note.textContent='Coinbase Advanced Trade live trades · 1-second '+activeMarket.asset+'-USD candles · '+candlesData.length+' bars · secondary spot confirmation; Kalshi contract bids remain the executable prices.';
   alerts.replaceChildren();const last=candlesData.at(-1);if(last)pill(activeMarket.asset+' 
   nextDelay=15000;
   if(!commodityTicker||Date.now()-commodityDiscoveryAt>60000){commodityTicker=await fetchCommodityTicker(activeMarket.asset);commodityDiscoveryAt=Date.now();}
   const response=await fetch('/api/data?mode=market-candles&ticker='+encodeURIComponent(commodityTicker),{cache:'no-store'});
   if(!response.ok)throw Error(activeMarket.asset+' contract candle HTTP '+response.status);
   const data=await response.json();
   const rows=(data.candles||[]).map(x=>({candleCloseAt:Number(x.end_period_ts)*1000,open:Number(x.open),high:Number(x.high),low:Number(x.low),close:Number(x.close),volume:Number(x.volume)}));
   mergeCandles(rows);lastCandleAt=(candlesData.at(-1)?.time||0)*1000;updateMarkers();
   const age=Date.now()-Date.parse(data.fetched_at||'');
   setStatus(Number.isFinite(age)&&age<30000?activeMarket.asset+' · KALSHI CONTRACT LIVE':'CONTRACT FEED STALE',Number.isFinite(age)&&age<30000);
   note.textContent=activeMarket.asset+' · '+commodityTicker+' · YES-bid contract candles, not underlying commodity spot price and not an official Pro Scalper call.';
   alerts.replaceChildren();const last=candlesData.at(-1);if(last)pill(activeMarket.asset+' YES BID '+(last.close*100).toFixed(1)+'¢');
   pill('KALSHI CONTRACT · RESEARCH ONLY','#ffd477');
  }
 }catch(error){
  setStatus('MARKET FEED ERROR · RETRYING');
  note.textContent=String(error?.message||error);
 }finally{pollBusy=false;pollTimer=setTimeout(poll,nextDelay);}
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
})();+last.close.toLocaleString('en-US',{maximumFractionDigits:6}));
   pill('1-SECOND SPOT · COINBASE','#ffd477');
  }else{
   nextDelay=15000;
   if(!commodityTicker||Date.now()-commodityDiscoveryAt>60000){commodityTicker=await fetchCommodityTicker(activeMarket.asset);commodityDiscoveryAt=Date.now();}
   const response=await fetch('/api/data?mode=market-candles&ticker='+encodeURIComponent(commodityTicker),{cache:'no-store'});
   if(!response.ok)throw Error(activeMarket.asset+' contract candle HTTP '+response.status);
   const data=await response.json();
   const rows=(data.candles||[]).map(x=>({candleCloseAt:Number(x.end_period_ts)*1000,open:Number(x.open),high:Number(x.high),low:Number(x.low),close:Number(x.close),volume:Number(x.volume)}));
   mergeCandles(rows);lastCandleAt=(candlesData.at(-1)?.time||0)*1000;updateMarkers();
   const age=Date.now()-Date.parse(data.fetched_at||'');
   setStatus(Number.isFinite(age)&&age<30000?activeMarket.asset+' · KALSHI CONTRACT LIVE':'CONTRACT FEED STALE',Number.isFinite(age)&&age<30000);
   note.textContent=activeMarket.asset+' · '+commodityTicker+' · YES-bid contract candles, not underlying commodity spot price and not an official Pro Scalper call.';
   alerts.replaceChildren();const last=candlesData.at(-1);if(last)pill(activeMarket.asset+' YES BID '+(last.close*100).toFixed(1)+'¢');
   pill('KALSHI CONTRACT · RESEARCH ONLY','#ffd477');
  }
 }catch(error){
  setStatus('MARKET FEED ERROR · RETRYING');
  note.textContent=String(error?.message||error);
 }finally{pollBusy=false;pollTimer=setTimeout(poll,nextDelay);}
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
})();+last.close.toLocaleString('en-US',{maximumFractionDigits:6}));
   pill('1-SECOND SPOT · COINBASE','#ffd477');
  }else{
   nextDelay=15000;
   if(!commodityTicker||Date.now()-commodityDiscoveryAt>60000){commodityTicker=await fetchCommodityTicker(activeMarket.asset);commodityDiscoveryAt=Date.now();}
   const response=await fetch('/api/data?mode=market-candles&ticker='+encodeURIComponent(commodityTicker),{cache:'no-store'});
   if(!response.ok)throw Error(activeMarket.asset+' contract candle HTTP '+response.status);
   const data=await response.json();
   const rows=(data.candles||[]).map(x=>({candleCloseAt:Number(x.end_period_ts)*1000,open:Number(x.open),high:Number(x.high),low:Number(x.low),close:Number(x.close),volume:Number(x.volume)}));
   mergeCandles(rows);lastCandleAt=(candlesData.at(-1)?.time||0)*1000;updateMarkers();
   const age=Date.now()-Date.parse(data.fetched_at||'');
   setStatus(Number.isFinite(age)&&age<30000?activeMarket.asset+' · KALSHI CONTRACT LIVE':'CONTRACT FEED STALE',Number.isFinite(age)&&age<30000);
   note.textContent=activeMarket.asset+' · '+commodityTicker+' · YES-bid contract candles, not underlying commodity spot price and not an official Pro Scalper call.';
   alerts.replaceChildren();const last=candlesData.at(-1);if(last)pill(activeMarket.asset+' YES BID '+(last.close*100).toFixed(1)+'¢');
   pill('KALSHI CONTRACT · RESEARCH ONLY','#ffd477');
  }
 }catch(error){
  setStatus('MARKET FEED ERROR · RETRYING');
  note.textContent=String(error?.message||error);
 }finally{pollBusy=false;pollTimer=setTimeout(poll,nextDelay);}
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
})();+last.close.toLocaleString('en-US',{maximumFractionDigits:6}));
   pill('1-SECOND SPOT · COINBASE','#ffd477');
  }else{
   nextDelay=15000;
   if(!commodityTicker||Date.now()-commodityDiscoveryAt>60000){commodityTicker=await fetchCommodityTicker(activeMarket.asset);commodityDiscoveryAt=Date.now();}
   const response=await fetch('/api/data?mode=market-candles&ticker='+encodeURIComponent(commodityTicker),{cache:'no-store'});
   if(!response.ok)throw Error(activeMarket.asset+' contract candle HTTP '+response.status);
   const data=await response.json();
   const rows=(data.candles||[]).map(x=>({candleCloseAt:Number(x.end_period_ts)*1000,open:Number(x.open),high:Number(x.high),low:Number(x.low),close:Number(x.close),volume:Number(x.volume)}));
   mergeCandles(rows);lastCandleAt=(candlesData.at(-1)?.time||0)*1000;updateMarkers();
   const age=Date.now()-Date.parse(data.fetched_at||'');
   setStatus(Number.isFinite(age)&&age<30000?activeMarket.asset+' · KALSHI CONTRACT LIVE':'CONTRACT FEED STALE',Number.isFinite(age)&&age<30000);
   note.textContent=activeMarket.asset+' · '+commodityTicker+' · YES-bid contract candles, not underlying commodity spot price and not an official Pro Scalper call.';
   alerts.replaceChildren();const last=candlesData.at(-1);if(last)pill(activeMarket.asset+' YES BID '+(last.close*100).toFixed(1)+'¢');
   pill('KALSHI CONTRACT · RESEARCH ONLY','#ffd477');
  }
 }catch(error){
  setStatus('MARKET FEED ERROR · RETRYING');
  note.textContent=String(error?.message||error);
 }finally{pollBusy=false;pollTimer=setTimeout(poll,nextDelay);}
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