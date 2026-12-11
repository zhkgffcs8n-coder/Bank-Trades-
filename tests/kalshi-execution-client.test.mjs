import test from 'node:test';
import assert from 'node:assert/strict';
import {kalshiClient} from '../netlify/functions/lib/kalshi-execution-client.mjs';

const credentials={keyId:'test-key',privateKeyPem:`-----BEGIN PRIVATE KEY-----
MC4CAQAwBQYDK2VwBCIEIFu5z9u9lG9u0Q0V3f4d9t5s4q2s1v8x7y6z5a4b3c2d
-----END PRIVATE KEY-----`};

test('manual exit snapshot includes archived orders for a closed market ticker',async()=>{
 const ticker='KXBTC15M-TEST';
 const requested=[];
 const payloads={
  '/portfolio/positions':{market_positions:[]},
  '/portfolio/fills':{fills:[]},
  '/historical/fills':{fills:[{fill_id:'fill-exit',order_id:'order-exit',ticker,count_fp:'1.00',action:'sell',side:'yes'}]},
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
});
