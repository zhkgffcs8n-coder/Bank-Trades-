import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {kalshiClient} from '../netlify/functions/lib/kalshi-execution-client.mjs';
import {verifyManualProtectionPending} from '../src/manual-position-protection.mjs';

const {privateKey}=generateKeyPairSync('ed25519');
const credentials={keyId:'test-key',privateKeyPem:privateKey.export({type:'pkcs8',format:'pem'})};

test('manual exit snapshot includes archived orders for a closed market ticker',async()=>{
 const ticker='KXBTC15M-TEST';
 const requested=[];
 const payloads={
  '/portfolio/positions':{market_positions:[]},
  '/portfolio/fills':{fills:[]},
  '/historical/fills':{fills:[{fill_id:'fill-exit',order_id:'order-exit',ticker,count_fp:'1.00',action:'sell',side:'yes',yes_price_dollars:'0.60',no_price_dollars:'0.40',fee_cost:'0.00'}]},
  '/portfolio/orders':{orders:[]},
  '/historical/orders':{orders:[{order_id:'order-exit',client_order_id:'client-exit',ticker,status:'executed',fill_count_fp:'1.00'}]}
 };
 const fetchImpl=async url=>{
  const parsed=new URL(url),path=parsed.pathname.replace('/trade-api/v2','');
  requested.push({path,ticker:parsed.searchParams.get('ticker')});
  const data=payloads[path];
  if(!data)throw Error('UNEXPECTED_PATH_'+path);
  return {ok:true,json:async()=>data,headers:{get:()=>null}};
 };
 const client=kalshiClient(credentials,{fetchImpl});
 const snapshot=await client.positionSnapshot({includeTickers:[ticker]});
 assert.equal(snapshot.complete,true);
 assert.ok(snapshot.at>0);
 assert.ok(requested.some(x=>x.path==='/historical/orders'&&x.ticker===ticker));
 assert.equal(snapshot.orders.find(x=>x.order_id==='order-exit')?.status,'executed');
 assert.equal(snapshot.fills.find(x=>x.fill_id==='fill-exit')?.order_id,'order-exit');
 const verified=verifyManualProtectionPending({ticker,clientOrderId:'client-exit',orderId:'order-exit',side:'up',qty:1,entryCents:50},snapshot);
 assert.equal(verified.status,'EXIT_ORDER_RECONCILED');
 assert.equal(verified.remaining,0);
});


test('full live account snapshot includes historical fills and orders for bot markets',async()=>{
 const ticker='KXBTC15M-TEST';
 const requested=[];
 const payloads={
  '/portfolio/balance':{balance:500},
  '/portfolio/positions':{market_positions:[]},
  '/portfolio/orders':{orders:[]},
  '/historical/orders':{orders:[{order_id:'manual-exit',client_order_id:'manual-client',ticker,status:'executed',fill_count_fp:'1.00'}]},
  '/portfolio/fills':{fills:[]},
  '/historical/fills':{fills:[{fill_id:'manual-fill',order_id:'manual-exit',ticker,count_fp:'1.00',action:'sell',side:'yes',yes_price_dollars:'0.60',fee_cost:'0.00'}]},
  '/portfolio/settlements':{settlements:[]}
 };
 const fetchImpl=async url=>{
  const parsed=new URL(url),path=parsed.pathname.replace('/trade-api/v2','');
  requested.push({path,ticker:parsed.searchParams.get('ticker')});
  const data=payloads[path];
  if(!data)throw Error('UNEXPECTED_PATH_'+path);
  return {ok:true,json:async()=>data,headers:{get:()=>null}};
 };
 const client=kalshiClient(credentials,{fetchImpl});
 const snapshot=await client.snapshot({includeTickers:[ticker]});
 assert.equal(snapshot.complete,true);
 assert.equal(snapshot.balanceCents,500);
 assert.ok(requested.some(x=>x.path==='/historical/orders'&&x.ticker===ticker));
 assert.ok(requested.some(x=>x.path==='/historical/fills'&&x.ticker===ticker));
 assert.equal(snapshot.orders.find(x=>x.order_id==='manual-exit')?.status,'executed');
 assert.equal(snapshot.fills.find(x=>x.fill_id==='manual-fill')?.order_id,'manual-exit');
});
