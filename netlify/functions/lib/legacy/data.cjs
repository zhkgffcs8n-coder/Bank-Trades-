const SERIES={
  BTC:'KXBTC15M',ETH:'KXETH15M',SOL:'KXSOL15M',XRP:'KXXRP15M',
  DOGE:'KXDOGE15M',BNB:'KXBNB15M',HYPE:'KXHYPE15M',ZEC:'KXZEC15M'
};

const reply=(code,obj)=>({
  statusCode:code,
  headers:{
    'Content-Type':'application/json',
    'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff'
  },
  body:JSON.stringify(obj)
});

async function get(url,timeout=7000){
  const c=new AbortController();
  const t=setTimeout(()=>c.abort(),timeout);
  try{
    const r=await fetch(url,{
      signal:c.signal,
      headers:{Accept:'application/json'}
    });
    if(!r.ok) throw Error('Upstream HTTP '+r.status);
    return await r.json();
  }finally{
    clearTimeout(t);
  }
}

const base='https://api.elections.kalshi.com/trade-api/v2';

function nearestExpiry(m,now){
  const fields=[
    m.expected_expiration_time,
    m.expiration_time,
    m.close_time
  ];

  const future=fields
    .map(x=>Date.parse(x))
    .filter(x=>Number.isFinite(x)&&x>now)
    .sort((a,b)=>a-b);

  return future[0]||null;
}

exports.handler=async event=>{
  if(event.httpMethod!=='GET') return reply(405,{error:'GET only'});

  const q=event.queryStringParameters||{};

  try{
    if(q.mode==='outcomes'){
      const tickers=[...new Set(String(q.tickers||'').split(','))];
      if(!tickers.length||tickers.length>8||tickers.some(t=>!/^[A-Z0-9-]{6,100}$/.test(t)||!Object.values(SERIES).some(s=>t.startsWith(s+'-'))))return reply(400,{error:'Invalid supported market tickers'});
      const results=await Promise.all(tickers.map(async ticker=>{
        try{
          const {market:m}=await get(base+'/markets/'+encodeURIComponent(ticker));
          if(m?.ticker!==ticker)throw Error('Mismatched market');
          const value=Number(m.settlement_value_dollars),result=m.result;
          const finalized=m.settlement_value_dollars!=null&&m.status==='finalized'&&m.market_type==='binary'&&m.is_provisional!==true&&['yes','no'].includes(result)&&Number.isFinite(Date.parse(m.settlement_ts))&&value===(result==='yes'?1:0);
          return {ticker,finalized,result:finalized?result:null,settledAt:finalized?m.settlement_ts:null};
        }catch{return {ticker,finalized:false,result:null,error:'Outcome unavailable'};}
      }));
      return reply(200,{fetched_at:new Date().toISOString(),source:'Kalshi finalized market records',results});
    }
    if((q.mode||'markets')==='markets'){
      const results=await Promise.all(
        Object.entries(SERIES).filter(([asset])=>!q.asset||q.asset===asset).map(async([asset,series])=>{
          try{
            const u=base+'/markets?'+new URLSearchParams({
              series_ticker:series,
              status:'open',
              limit:'100'
            });

            const d=await get(u,q.live==='1'?4500:11000);
            const now=Date.now();

            const arr=(d.markets||[])
              .map(m=>{
                const expiry=nearestExpiry(m,now);
                return {
                  ...m,
                  expires_at:expiry ? new Date(expiry).toISOString() : null
                };
              })
              .filter(m=>{
                if(!m.expires_at) return false;

                const remaining=Date.parse(m.expires_at)-now;

                return (
                  (m.status==='active'||m.status==='open') &&
                  remaining>0 &&
                  remaining<=16*60*1000
                );
              })
              .sort(
                (a,b)=>Date.parse(a.expires_at)-Date.parse(b.expires_at)
              );

            return {
              asset,
              series,
              market:arr[0]||null,
              quote_received_at:new Date(now).toISOString(),
              available:true
            };

          }catch(e){
            return {
              asset,
              series,
              market:null,
              available:false,
              error:String(e.message).slice(0,100)
            };
          }
        })
      );

      return reply(200,{
        source:'Kalshi public API',
        fetched_at:new Date().toISOString(),
        results
      });
    }

    if(q.mode==='candles'){
      const asset=String(q.asset||'').toUpperCase(),ticker=String(q.ticker||'');
      if(!SERIES[asset]||!ticker.startsWith(SERIES[asset]+'-')||!/^[A-Z0-9-]{6,100}$/.test(ticker))return reply(400,{error:'Invalid market'});
      const end=Math.floor(Date.now()/1000),start=end-3600;
      const params=new URLSearchParams({start_ts:String(start),end_ts:String(end),period_interval:'1'});
      const d=await get(base+'/series/'+encodeURIComponent(SERIES[asset])+'/markets/'+encodeURIComponent(ticker)+'/candlesticks?'+params);
      return reply(200,{ticker,fetched_at:new Date().toISOString(),period_minutes:1,source:'Kalshi contract candles',candlesticks:d.candlesticks||[]});
    }
    if(q.mode==='signals'){
      const {rankMarkets}=require('./signal-engine.cjs');
      const results=await Promise.all(Object.entries(SERIES).map(async([asset,series])=>{
        try{
          const url=base+'/markets?'+new URLSearchParams({series_ticker:series,status:'open',limit:'100'});
          const d=await get(url,11000);
          const now=Date.now();
          const markets=(d.markets||[]).map(m=>{
            const expiry=nearestExpiry(m,now);
            return {...m,expires_at:expiry?new Date(expiry).toISOString():null};
          }).filter(m=>m.expires_at&&Date.parse(m.expires_at)>now&&Date.parse(m.expires_at)-now<=16*60*1000);
          return {asset,series,signals:rankMarkets(markets,now),error:null};
        }catch(e){return {asset,series,signals:[],error:String(e.message).slice(0,100)};}
      }));
      return reply(200,{source:'Kalshi public API',fetched_at:new Date().toISOString(),
        research_only:true,calibrated_probabilities:false,results});
    }

    if(q.mode==='gold-round'){
      const data=await get(base+'/markets?series_ticker=KXGOLD15M&status=open&limit=20',4500);
      const now=Date.now();
      const market=(data.markets||[]).find(m=>Date.parse(m.open_time)<=now&&Date.parse(m.close_time)>now)||null;
      return reply(200,{market,fetched_at:new Date().toISOString()});
    }

    if(q.mode==='commodities'){
      // Query the actual 15-minute commodity series directly. The general
      // events endpoint can omit nested markets and does not reliably label
      // the commodity on each event.
      const series=[
        ['GOLD','KXGOLD15M'],['SILVER','KXSILVER15M'],
        ['PLATINUM','KXPLATINUM15M'],['PALLADIUM','KXPALLADIUM15M'],
        ['COPPER','KXCOPPER15M'],['OIL','KXWTI15M'],
        ['NATURAL GAS','KXNATGAS15M'],['BRENT','KXBRENT15M']
      ];
      const now=Date.now();
      const results=await Promise.all(series.map(async([commodity,series_ticker])=>{
        try{
          const params=new URLSearchParams({series_ticker,status:'open',limit:'30'});
          const data=await get(base+'/markets?'+params.toString(),6500);
          const markets=(data.markets||[]).map(m=>({
            ticker:m.ticker,series_ticker:m.series_ticker||series_ticker,
            title:m.title||commodity,subtitle:m.subtitle||null,
            status:m.status||'open',open_time:m.open_time||null,
            close_time:m.close_time||m.expiration_time||m.expected_expiration_time||null,
            expected_expiration_time:m.expected_expiration_time||null,
            yes_bid:m.yes_bid,yes_bid_dollars:m.yes_bid_dollars,
            yes_ask:m.yes_ask,yes_ask_dollars:m.yes_ask_dollars,
            no_bid:m.no_bid,no_bid_dollars:m.no_bid_dollars,
            no_ask:m.no_ask,no_ask_dollars:m.no_ask_dollars,
            volume:m.volume,volume_24h:m.volume_24h
          })).filter(m=>{
            const open=Date.parse(m.open_time),close=Date.parse(m.close_time);
            return Number.isFinite(close)&&close>now&&(!Number.isFinite(open)||open<=now);
          }).sort((a,b)=>Date.parse(a.close_time)-Date.parse(b.close_time));
          return {commodity,series_ticker,markets,error:null};
        }catch(error){return {commodity,series_ticker,markets:[],error:String(error.message||error).slice(0,120)};}
      }));
      const events=results.map(r=>({commodity:r.commodity,series_ticker:r.series_ticker,
        title:r.commodity+' 15-minute',markets:r.markets}));
      return reply(200,{source:'Kalshi public 15-minute commodity series',fetched_at:new Date().toISOString(),
        refresh_hint_ms:1000,entry_window_seconds:120,commodities:series.map(x=>x[0]),
        results,events,research_only:true});
    }

    if(q.mode==='market-candles'){
      const ticker=String(q.ticker||'');
      if(!/^[A-Z0-9-]{6,100}$/.test(ticker))return reply(400,{error:'Invalid market ticker'});
      const end=Math.floor(Date.now()/1000),start=end-6*3600;
      const params=new URLSearchParams({market_tickers:ticker,start_ts:String(start),end_ts:String(end),period_interval:'1'});
      const data=await get(base+'/markets/candlesticks?'+params.toString(),7000);
      const market=(data.markets||[]).find(row=>row.market_ticker===ticker);
      if(!market)throw Error('Market candles unavailable');
      const candles=(market.candlesticks||[]).map(c=>{
        const value=(obj,key)=>{
          const raw=obj?.[key+'_dollars']??obj?.[key];
          const number=Number(raw);
          return Number.isFinite(number)?number:null;
        };
        const bid=c.yes_bid||{},trade=c.price||{};
        const read=key=>value(bid,key)??value(trade,key);
        const open=read('open'),high=read('high'),low=read('low'),close=read('close');
        return {end_period_ts:c.end_period_ts,open,high,low,close,volume:Number(c.volume_fp??c.volume??0)};
      }).filter(c=>Number.isFinite(c.end_period_ts)&&[c.open,c.high,c.low,c.close].every(Number.isFinite)&&c.open>0&&c.high>0&&c.low>0&&c.close>0);
      return reply(200,{ticker,source:'Kalshi YES bid contract candles · research chart, not spot or settlement oracle',fetched_at:new Date().toISOString(),candles});
    }

    if(q.mode==='orderbook'){
      const ticker=String(q.ticker||'');

      if(!/^[A-Z0-9-]{6,100}$/.test(ticker))
        return reply(400,{error:'Invalid ticker'});

      const d=await get(
        base+'/markets/'+encodeURIComponent(ticker)+'/orderbook?depth='+(q.live==='1'?'1':'10'),q.live==='1'?1100:7000
      );

      return reply(200,{
        fetched_at:new Date().toISOString(),
        orderbook:d.orderbook||d
      });
    }

    if(q.mode==='btc-candles'||q.mode==='asset-candles'){
      const asset=q.mode==='btc-candles'?'BTC':String(q.asset||'').toUpperCase();
      if(!Object.hasOwn(SERIES,asset))return reply(400,{error:'Invalid asset'});
      const pair=asset+'-USD';
      const granularity=Number(q.granularity||60);
      if(![60,300,900,3600].includes(granularity))return reply(400,{error:'Invalid candle interval'});
      const end=Math.floor(Date.now()/(granularity*1000))*granularity*1000;
      const start=end-240*granularity*1000;
      const url='https://api.exchange.coinbase.com/products/'+pair+'/candles?'+new URLSearchParams({granularity:String(granularity),start:new Date(start).toISOString(),end:new Date(end).toISOString()});
      const rows=await get(url,6500);
      if(!Array.isArray(rows))throw Error('Invalid spot candle feed');
      const candles=rows.filter(x=>Array.isArray(x)&&x.length>=6&&x.slice(0,6).every(Number.isFinite)&&x[0]*1000<end).map(x=>({t:x[0],low:x[1],high:x[2],open:x[3],close:x[4],volume:x[5]})).sort((a,b)=>a.t-b.t);
      return reply(200,{asset,source:'Coinbase Exchange '+pair+' completed candles; not Kalshi settlement oracle',fetched_at:new Date().toISOString(),granularity_seconds:granularity,candles});
    }
    if(q.mode==='spot'){
      const asset=String(q.asset||'').toUpperCase();

      if(!SERIES[asset])
        return reply(400,{error:'Invalid asset'});

      const d=await get(
        'https://api.coinbase.com/v2/prices/'+asset+'-USD/spot',
        5000
      );

      const price=Number(d?.data?.amount);

      if(!Number.isFinite(price)||price<=0)
        throw Error('Spot unavailable');

      return reply(200,{
        asset,
        price,
        fetched_at:new Date().toISOString(),
        source:'Coinbase spot (not Kalshi settlement oracle)'
      });
    }

    return reply(404,{error:'Unknown mode'});

  }catch(e){
    return reply(502,{
      error:'Feed unavailable',
      detail:String(e.message).slice(0,150)
    });
  }
};
