import {createPrivateKey,sign,constants} from 'node:crypto';
export function signedHeaders({keyId,privateKeyPem},method,path,now=Date.now()){
 const timestamp=String(now),key=createPrivateKey(privateKeyPem);
 const message=Buffer.from(timestamp+method+path.split('?')[0]);
 let signature;
 if(key.asymmetricKeyType==='ed25519')signature=sign(null,message,key);
 else if(key.asymmetricKeyType==='rsa')signature=sign('sha256',message,{key,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:constants.RSA_PSS_SALTLEN_DIGEST});
 else throw Error('UNSUPPORTED_KALSHI_KEY_TYPE');
 return {'KALSHI-ACCESS-KEY':keyId,'KALSHI-ACCESS-TIMESTAMP':timestamp,
 'KALSHI-ACCESS-SIGNATURE':signature.toString('base64'),Accept:'application/json','Content-Type':'application/json'};
}
export function kalshiClient(credentials,{fetchImpl=fetch,environment='production',allowWrites=false,allowCancellation=false}={}){
 if(!['production','demo'].includes(environment))throw Error('INVALID_ENVIRONMENT');
 const base=environment==='production'?'https://external-api.kalshi.com':'https://external-api.demo.kalshi.co';
 async function request(method,path,body){
  if(!path.startsWith('/trade-api/v2/')||path.includes('..'))throw Error('INVALID_PATH');
  if(method!=='GET'&&!allowWrites&&!(method==='DELETE'&&allowCancellation&&path.startsWith('/trade-api/v2/portfolio/events/orders/')))throw Error('EXCHANGE_WRITES_DISABLED');
  const signal=AbortSignal.timeout(7000);
  for(let attempt=0;;attempt++){
   const response=await fetchImpl(base+path,{method,headers:signedHeaders(credentials,method,path),redirect:'error',signal,...(body?{body:JSON.stringify(body)}:{})});
   if(response.ok)return response.json();
   if(method!=='GET'||response.status!==429||attempt>=2){
    const error=Error('KALSHI_HTTP_'+response.status);
    const data=typeof response.clone==='function'?await response.clone().json().catch(()=>null):null;
    const code=data?.error?.code,details=data?.error?.details;
    // Log only allowlisted machine-readable auth diagnostics, never response
    // bodies, account information, or credential material.
    if(typeof code==='string'&&/^[a-z][a-z_]{2,45}$/.test(code))error.exchangeCode=code;
    if(typeof details==='string'&&/^[A-Z0-9_]{2,64}$/.test(details))error.authDetails=details;
    throw error;
   }
   const retryAfter=response.headers?.get('retry-after');
   const delay=retryAfter==null?500*2**attempt:/^\d+$/.test(retryAfter)?Number(retryAfter)*1000:Date.parse(retryAfter)-Date.now();
   if(!Number.isFinite(delay)||delay>2000)throw Error('KALSHI_HTTP_429');
   await response.body?.cancel();
   await new Promise(resolve=>setTimeout(resolve,Math.max(100,delay)));
  }
 }
 async function pages(path,field,filters={}){
  const all=[],seen=new Set();let cursor='';
  for(let n=0;n<100;n++){
   const query=new URLSearchParams({...filters,limit:'100',...(cursor?{cursor}:{})});
   const page=await request('GET',path+'?'+query);
   if(!Array.isArray(page[field]))throw Error('INVALID_'+field.toUpperCase());
   all.push(...page[field]);if(!page.cursor)return all;
   if(seen.has(page.cursor))throw Error('CURSOR_LOOP');seen.add(page.cursor);cursor=page.cursor;
  }throw Error('PAGINATION_LIMIT');
 }
 return {request,pages,
  async positionSnapshot({includeTickers=[]}={}){
   // Position protection needs only positions, fills (basis/reconciliation),
   // and open orders (resting-order/pending-exit safety). Avoid unrelated
   // balance and settlement reads that increase 429 pressure.
   const positions=await pages('/trade-api/v2/portfolio/positions','market_positions');
   const tickers=[...new Set([
    ...positions.filter(p=>Math.abs(Number(p.position_fp??p.position)||0)>1e-7).map(p=>p.ticker).filter(Boolean),
    ...(Array.isArray(includeTickers)?includeTickers:[]).filter(t=>typeof t==='string'&&t.length>0)
   ])];
   const liveFills=[],historicalFills=[];
   // Kalshi moves older fills out of /portfolio/fills at a rolling cutoff.
   // Reconstruct each currently-open market from BOTH stores; ticker filters
   // keep the history read bounded to markets whose positions need protection.
   for(const ticker of tickers){
    const filter={ticker};
    liveFills.push(...await pages('/trade-api/v2/portfolio/fills','fills',filter));
    historicalFills.push(...await pages('/trade-api/v2/historical/fills','fills',filter));
   }
   const byId=new Map();
   for(const fill of [...historicalFills,...liveFills]){
    const id=fill.fill_id||fill.trade_id;
    if(!id)throw Error('MANUAL_FILL_LEDGER_INCOMPLETE');
    const prior=byId.get(id);
    if(prior&&JSON.stringify(prior)!==JSON.stringify(fill))throw Error('MANUAL_FILL_CONFLICT');
    byId.set(id,fill);
   }
   const fills=[...byId.values()];
   // Finished orders are archived out of portfolio/orders at Kalshi's
   // orders_updated_ts cutoff. A pending manual exit can therefore disappear
   // from the live endpoint while its fills remain in historical/fills.
   // Read historical orders for the exact tickers being reconciled and merge
   // by order_id; resting orders remain sourced from portfolio/orders.
   const liveOrders=await pages('/trade-api/v2/portfolio/orders','orders');
   const historicalOrders=[];
   for(const ticker of tickers){
    historicalOrders.push(...await pages('/trade-api/v2/historical/orders','orders',{ticker}));
   }
   const orderById=new Map();
   for(const order of [...historicalOrders,...liveOrders]){
    if(!order.order_id)throw Error('MANUAL_ORDER_LEDGER_INCOMPLETE');
    const prior=orderById.get(order.order_id);
    if(prior&&JSON.stringify(prior)!==JSON.stringify(order))throw Error('MANUAL_ORDER_CONFLICT');
    orderById.set(order.order_id,order);
   }
   const orders=[...orderById.values()];
   return {orders,fills,positions,at:Date.now(),complete:true};
  },
  async snapshot({includeTickers=[]}={}){
   // Build one complete production snapshot and include archived Kalshi evidence
   // for every market touched by this bot. Manual exits are not bot order intents,
   // and Kalshi eventually moves their fills/orders out of the portfolio endpoints.
   let snapshotPhase='BALANCE';
   try{
    const balance=await request('GET','/trade-api/v2/portfolio/balance');
    snapshotPhase='POSITIONS';
    const positions=await pages('/trade-api/v2/portfolio/positions','market_positions');
    const tickers=[...new Set([
     ...positions.filter(p=>Math.abs(Number(p.position_fp??p.position)||0)>1e-7).map(p=>p.ticker).filter(Boolean),
     ...(Array.isArray(includeTickers)?includeTickers:[]).filter(t=>typeof t==='string'&&t.length>0)
    ])];
    snapshotPhase='ORDERS';
    const orders=await pages('/trade-api/v2/portfolio/orders','orders');
    snapshotPhase='HISTORICAL_ORDERS';
    const historicalOrders=[];
    for(const ticker of tickers)historicalOrders.push(...await pages('/trade-api/v2/historical/orders','orders',{ticker}));
    const orderById=new Map();
    for(const order of [...historicalOrders,...orders]){
     if(!order.order_id)throw Error('MANUAL_ORDER_LEDGER_INCOMPLETE');
     const prior=orderById.get(order.order_id);
     if(prior&&JSON.stringify(prior)!==JSON.stringify(order))throw Error('MANUAL_ORDER_CONFLICT');
     orderById.set(order.order_id,order);
    }
    snapshotPhase='FILLS';
    const fills=await pages('/trade-api/v2/portfolio/fills','fills');
    snapshotPhase='HISTORICAL_FILLS';
    const historicalFills=[];
    for(const ticker of tickers)historicalFills.push(...await pages('/trade-api/v2/historical/fills','fills',{ticker}));
    const fillById=new Map();
    for(const fill of [...historicalFills,...fills]){
     const id=fill.fill_id||fill.trade_id;
     if(!id)throw Error('MANUAL_FILL_LEDGER_INCOMPLETE');
     const prior=fillById.get(id);
     if(prior&&JSON.stringify(prior)!==JSON.stringify(fill))throw Error('MANUAL_FILL_CONFLICT');
     fillById.set(id,fill);
    }
    snapshotPhase='SETTLEMENTS';
    const settlements=await pages('/trade-api/v2/portfolio/settlements','settlements');
    return {balanceCents:balance.balance,orders:[...orderById.values()],fills:[...fillById.values()],positions,settlements,at:Date.now(),complete:true};
   }catch(error){
    if(error&&typeof error==='object')error.snapshotPhase=snapshotPhase;
    throw error;
   }
  },
  create:body=>request('POST','/trade-api/v2/portfolio/events/orders',body),
  cancel:order=>request('DELETE','/trade-api/v2/portfolio/events/orders/'+encodeURIComponent(order.order_id)+'?'+new URLSearchParams({market_ticker:order.ticker}))};
}
