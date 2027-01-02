import test from 'node:test';import assert from 'node:assert/strict';
import {qualifiesLiveEntry,initialState,makeOrder,reconcile,exitAction,submitIntent,emergencyStop,releaseFailures,validateLimits,HARD_RISK_CAPS} from '../src/live-execution.mjs';
import {releaseStatus} from '../netlify/functions/lib/kalshi-release-gate.mjs';
import {accountRisk} from '../src/live-accounting.mjs';
import {kalshiClient,signedHeaders} from '../netlify/functions/lib/kalshi-execution-client.mjs';
import {checkDemoConnection} from '../netlify/functions/kalshi-demo-check.mjs';
import {generateKeyPairSync,verify,constants} from 'node:crypto';
const pair=generateKeyPairSync('rsa',{modulusLength:2048});const credentials={keyId:'test-key',privateKeyPem:pair.privateKey.export({type:'pkcs8',format:'pem'})};
const snapshot=()=>({complete:true,at:Date.now(),balanceCents:10000,orders:[],fills:[],positions:[]});
test('RSA-PSS signs method and path without query string',()=>{const h=signedHeaders(credentials,'GET','/trade-api/v2/portfolio/orders?cursor=x',123);assert.ok(verify('sha256',Buffer.from('123GET/trade-api/v2/portfolio/orders'),{key:pair.publicKey,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:constants.RSA_PSS_SALTLEN_DIGEST},Buffer.from(h['KALSHI-ACCESS-SIGNATURE'],'base64')));});
test('Ed25519 signs the same Kalshi pre-sign message directly',()=>{
 const ed=generateKeyPairSync('ed25519'),pem=ed.privateKey.export({type:'pkcs8',format:'pem'});
 const h=signedHeaders({keyId:'ed-test',privateKeyPem:pem},'GET','/trade-api/v2/portfolio/balance?limit=5',123);
 assert.ok(verify(null,Buffer.from('123GET/trade-api/v2/portfolio/balance'),ed.publicKey,Buffer.from(h['KALSHI-ACCESS-SIGNATURE'],'base64')));
});
test('all four side/action combinations map to the single YES book',()=>{for(const [side,action,book,price] of [['up','buy','bid','0.6000'],['down','buy','ask','0.4000'],['up','sell','ask','0.6000'],['down','sell','bid','0.4000']]){const o=makeOrder({ticker:'BTC-ROUND',side,action,qty:1,priceCents:60});assert.equal(o.side,book);assert.equal(o.price,price);assert.equal(o.reduce_only,action==='sell');assert.equal(o.time_in_force,'immediate_or_cancel');}});
test('live order builder preserves Kalshi exchange index from the market quote',()=>{const order=makeOrder({ticker:'BTC-ROUND',side:'up',action:'buy',qty:1,priceCents:42,exchangeIndex:2});assert.equal(order.exchange_index,2);});
test('release cannot be enabled by incomplete or absent evidence',()=>{assert.equal(releaseStatus().canTrade,false);assert.ok(releaseStatus().failures.length);assert.equal(releaseFailures({},'commit').length,8);});
test('transport rejects writes by default',async()=>{const client=kalshiClient(credentials,{fetchImpl:()=>{throw Error('unexpected network')}});await assert.rejects(client.create({}),/WRITES_DISABLED/);});
test('pagination visits subsequent pages and rejects loops',async()=>{let n=0;const client=kalshiClient(credentials,{fetchImpl:async()=>({ok:true,json:async()=>({orders:[++n],cursor:n===1?'next':''})})});assert.deepEqual(await client.pages('/trade-api/v2/portfolio/orders','orders'),[1,2]);const looping=kalshiClient(credentials,{fetchImpl:async()=>({ok:true,json:async()=>({orders:[],cursor:'same'})})});await assert.rejects(looping.pages('/trade-api/v2/portfolio/orders','orders'),/CURSOR_LOOP/);});
test('profit, loss and trailing exit triggers use the position entry',()=>{const p={entryCents:50,profitPct:15,stopPct:8};assert.equal(exitAction({...p,bidCents:60}),'TAKE_PROFIT');assert.equal(exitAction({...p,bidCents:45}),'STOP_LOSS');assert.equal(exitAction({...p,bidCents:53,peakCents:57}),'TRAILING_EXIT');assert.equal(exitAction({...p,bidCents:51}),null);});
test('reconciliation rejects unexplained positions and missing fills',()=>{const s=initialState(),snap=snapshot();snap.positions=[{ticker:'BTC-ROUND',position_fp:'1.00'}];assert.throws(()=>reconcile(s,snap),/POSITION_MISMATCH/);s.intents=[{id:'ours',ticker:'BTC-ROUND',status:'UNKNOWN',qty:1,side:'up',action:'buy'}];snap.orders=[{order_id:'one',client_order_id:'ours',ticker:'BTC-ROUND',fill_count_fp:'1.00',status:'executed'}];assert.throws(()=>reconcile(s,snap),/FILL_COUNT_MISMATCH/);snap.fills=[{fill_id:'f',order_id:'one',count_fp:'1.00'}];reconcile(s,snap);assert.equal(s.intents[0].status,'RECONCILED');});
function setup(){const state=initialState();state.enabled=true;state.stopped=false;state.limits.entryAmountCents=100;let writes=0,calls=0;return {state,snapshot:snapshot(),quote:{ticker:'BTC-ROUND',at:Date.now(),expiresAt:Date.now()+120000,upAsk:50,upBid:49},signal:{ticker:'BTC-ROUND',at:Date.now(),action:'BUY UP'},client:{create:async()=>{calls++;return {order_id:'test'}}},persist:async()=>{writes++},checkStopped:async()=>false,stats:()=>({writes,calls})};}
test('submitIntent forwards the Kalshi market exchange index to the real order request',async()=>{const x=setup();x.quote.exchangeIndex=2;let submitted=null;x.client.create=async order=>{submitted=order;return {order_id:'exchange-index-test'}};await submitIntent(x);assert.equal(submitted.exchange_index,2);});
test('spending is reserved durably before an exchange request',async()=>{const x=setup();await submitIntent(x);assert.equal(x.state.intents[0].reserve,60);assert.equal(x.stats().calls,1);assert.equal(x.stats().writes,3);await assert.rejects(submitIntent(x),/UNRESOLVED_ORDER/);assert.equal(x.stats().calls,1);});
test('limits and stop block all exchange requests',async()=>{const x=setup();x.state.limits.orderCents=40;await assert.rejects(submitIntent(x),/SPENDING_LIMIT/);assert.equal(x.stats().calls,0);x.state.limits.orderCents=100;x.checkStopped=async()=>true;await assert.rejects(submitIntent(x),/TRADING_STOPPED/);assert.equal(x.stats().calls,0);assert.throws(()=>validateLimits({}),/INVALID_LIMIT/);});
test('unknown order outcome freezes trading and is not retried',async()=>{const x=setup();let calls=0;x.client.create=async()=>{calls++;throw Error('timeout')};await assert.rejects(submitIntent(x),/OUTCOME_UNKNOWN/);assert.equal(x.state.intents[0].status,'UNKNOWN');await assert.rejects(submitIntent(x),/TRADING_STOPPED/);assert.equal(calls,1);});
test('stop is persisted before cancellation and cancellation failure is visible',async()=>{const state=initialState();state.intents=[{id:'ours'}];let saved=false;const client={snapshot:async()=>({complete:true,orders:[{order_id:'o',ticker:'BTC-ROUND',client_order_id:'ours',status:'resting'}]}),cancel:async()=>{assert.ok(saved);throw Error('network')}};await assert.rejects(emergencyStop({state,client,persist:async()=>{saved=true}}),/STOPPED_CANCEL_FAILED:o/);assert.equal(state.stopped,true);assert.equal(state.enabled,false);});
test('stop during intent persistence blocks exchange submission',async()=>{
 const x=setup();
 x.checkStopped=async()=>x.state.intents[0]?.status==='SUBMITTING';
 await assert.rejects(submitIntent(x),/STOPPED_BEFORE_SUBMISSION/);
 assert.equal(x.stats().calls,0);
 assert.equal(x.state.intents[0].status,'ABORTED');
});
test('a quote that ages during persistence blocks exchange submission',async()=>{
 const x=setup();
 x.clock=()=>x.quote.at+20000;
 await assert.rejects(submitIntent(x),/STALE_BEFORE_SUBMISSION/);
 assert.equal(x.stats().calls,0);
});
test('Kalshi rate limit retries reads but never order writes',async()=>{
 let calls=0;
 const client=kalshiClient(credentials,{allowWrites:true,fetchImpl:async()=>{
  if(++calls===2)return {ok:true,json:async()=>({balance:100})};
  return {ok:false,status:429,headers:new Headers({'retry-after':'0'})};
 }});
 assert.equal((await client.request('GET','/trade-api/v2/portfolio/balance')).balance,100);
 await assert.rejects(client.create({}),/KALSHI_HTTP_429/);
 assert.equal(calls,3);
});

test('live execution rejects an entry when Kalshi ask has moved materially beyond the Pro Scalper call',()=>{
 const signal={entryReference:56};
 assert.equal(entryPriceMatchesSignal(signal,{downAsk:56},'down'),true);
 assert.equal(entryPriceMatchesSignal(signal,{downAsk:57},'down'),false);
 assert.equal(entryPriceMatchesSignal(signal,{downAsk:58},'down'),false);
 assert.equal(entryPriceMatchesSignal(signal,{downAsk:82},'down'),false);
 assert.equal(entryPriceMatchesSignal({},{downAsk:56},'down'),false);
});

test('live modes only adjust screening of already qualified entries',()=>{
 const signal={action:'BUY DOWN',score:65,roundAssessment:{entryQualified:true},entryGate:{finalAction:'BUY DOWN'}};
 assert.equal(qualifiesLiveEntry(signal,'easy'),false);
 assert.equal(qualifiesLiveEntry(signal),true);
 assert.equal(qualifiesLiveEntry({...signal,score:55},'balanced'),false);
 assert.equal(qualifiesLiveEntry({...signal,score:55},'extreme'),true);
 assert.equal(qualifiesLiveEntry({...signal,entryGate:{finalAction:'WAIT'}},'extreme'),false);
});
test('demo credentials are used only for a read to the demo host',async()=>{
 const {checkDemoConnection}=await import('../netlify/functions/kalshi-demo-check.mjs');
 const env={KALSHI_DEMO_KEY_ID:credentials.keyId,KALSHI_DEMO_PRIVATE_KEY:credentials.privateKeyPem};
 assert.equal(await checkDemoConnection(env,async(url,options)=>{
  assert.equal(url,'https://external-api.demo.kalshi.co/trade-api/v2/portfolio/balance');
  assert.equal(options.method,'GET');
  return {ok:true,json:async()=>({balance:0})};
 }),'DEMO_AUTHENTICATED');
 assert.equal(await checkDemoConnection({},()=>assert.fail('Unexpected request')),'DEMO_CREDENTIALS_MISSING');
});
test('Demo account verification accepts an Ed25519 key and signs its balance read',async()=>{
 const ed=generateKeyPairSync('ed25519'),privateKeyPem=ed.privateKey.export({type:'pkcs8',format:'pem'});
 assert.equal(await checkDemoConnection({KALSHI_DEMO_KEY_ID:'ed-demo',KALSHI_DEMO_PRIVATE_KEY:privateKeyPem},async(url,options)=>{
  assert.equal(url,'https://external-api.demo.kalshi.co/trade-api/v2/portfolio/balance');
  const message=Buffer.from(options.headers['KALSHI-ACCESS-TIMESTAMP']+'GET/trade-api/v2/portfolio/balance');
  assert.ok(verify(null,message,ed.publicKey,Buffer.from(options.headers['KALSHI-ACCESS-SIGNATURE'],'base64')));
  return {ok:true,json:async()=>({balance:0})};
 }),'DEMO_AUTHENTICATED');
});
test('emergency stop reconciles a partial fill from the post-cancel snapshot',async()=>{
 const state=initialState(),ticker='BTC-ROUND';
 state.intents=[{id:'ours',ticker,side:'up',action:'buy',qty:1,status:'UNKNOWN'}];
 let canceled=false;
 const client={
  snapshot:async()=>({...snapshot(),
   orders:[{order_id:'o',client_order_id:'ours',ticker,status:canceled?'canceled':'resting',fill_count_fp:'0.5'}],
   fills:[{fill_id:'f',order_id:'o',count_fp:'0.5'}],positions:[{ticker,position_fp:'0.5'}]}),
  cancel:async()=>{canceled=true}
 };
 const result=await emergencyStop({state,client,persist:async()=>{}});
 assert.equal(result.cancelled,true);
 assert.equal(result.positionsClosed,false);
 assert.equal(state.intents[0].filled,.5);
 assert.equal(state.intents[0].status,'RECONCILED');
});

test('snapshot freshness is stamped after the complete account read',async()=>{
 const started=Date.now();let lastReadFinished=0;
 const client=kalshiClient(credentials,{fetchImpl:async url=>{
  await new Promise(r=>setTimeout(r,2));
  lastReadFinished=Date.now();
  const field=url.includes('/orders')?'orders':url.includes('/fills')?'fills':url.includes('/positions')?'market_positions':'settlements';
  return {ok:true,json:async()=>url.includes('/balance')?{balance:100}:{[field]:[]}};
 }});
 const snap=await client.snapshot();
 assert.ok(snap.at>=started);
 assert.ok(snap.at>=lastReadFinished);
 assert.ok(Date.now()-snap.at<1000);
 assert.equal(snap.complete,true);
});
test('account evidence aging during persistence prevents submission',async()=>{
 const x=setup();x.snapshot.at=Date.now()-9000;x.clock=()=>Date.now()+2000;
 await assert.rejects(submitIntent(x),/STALE_BEFORE_SUBMISSION/);assert.equal(x.stats().calls,0);
});

test('credential enrollment validates the same production host and balance schema as execution',async()=>{
 const {verifyKalshi}=await import('../netlify/functions/kalshi-credentials.mjs');
 const valid=await verifyKalshi(credentials.keyId,credentials.privateKeyPem,async(url,opts)=>{
  assert.equal(url,'https://external-api.kalshi.com/trade-api/v2/portfolio/balance');assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');
  return {ok:true,status:200,json:async()=>({balance:0})};
 });assert.equal(valid.ok,true);
 await assert.rejects(verifyKalshi(credentials.keyId,credentials.privateKeyPem,async()=>({ok:true,json:async()=>({})})),/INVALID_ACCOUNT_BALANCE/);
});

test('emergency stop cannot confirm cancellation from an incomplete exchange snapshot',async()=>{
 for(const incompleteRead of [1,2]){
  const state=initialState();
  state.enabled=true;
  state.stopped=false;
  state.intents=[{id:'ours',status:'RECONCILED'}];
  let reads=0,cancels=0;
  const client={
   snapshot:async()=>++reads===incompleteRead?{complete:false,orders:[]}:
    {...snapshot(),orders:[{order_id:'o',client_order_id:'ours',status:'resting'}]},
   cancel:async()=>{cancels++}
  };
  await assert.rejects(emergencyStop({state,client,persist:async()=>{}}),
   incompleteRead===1?/STOPPED_CANCELLATION_SNAPSHOT_FAILED/:/STOPPED_CANCELLATION_UNVERIFIED/);
  assert.equal(cancels,incompleteRead-1);
  assert.equal(state.stopped,true);
  assert.equal(state.enabled,false);
 }
});

test('snapshot failure identifies only the fixed read phase without changing requests',async()=>{
 const phases=[['balance','BALANCE'],['orders','ORDERS'],['fills','FILLS'],['positions','POSITIONS'],['settlements','SETTLEMENTS']];
 for(const [failed,expected] of phases){
  const requests=[];
  const client=kalshiClient(credentials,{environment:'demo',fetchImpl:async url=>{
   requests.push(url);
   if(url.includes('/'+failed))throw new TypeError('private upstream transport detail');
   const field=url.includes('/orders')?'orders':url.includes('/fills')?'fills':url.includes('/positions')?'market_positions':'settlements';
   return {ok:true,json:async()=>url.includes('/balance')?{balance:100}:{[field]:[]}};
  }});
  await assert.rejects(client.snapshot(),error=>{
   assert.equal(error.snapshotPhase,expected);
   assert.equal(error.message,'private upstream transport detail');
   return true;
  });
  const expectedRequests={balance:1,positions:2,orders:3,fills:4,settlements:5};
  assert.equal(requests.length,expectedRequests[failed]);
 }
});

test('live execution enforces five-position cap even with higher persisted limits',async()=>{
 const x=setup();
 x.state.limits.maxPositions=5;
 // Isolate the exposure check: the independently enforced loss/spend limits must not reject first.
 x.state.limits.lossCents=10000;
 x.state.limits.dailyCents=10000;
 for(let n=0;n<5;n++)x.state.intents.push({id:'prior-'+n,ticker:'OLD-ROUND-'+n,side:'up',action:'buy',qty:1,status:'RECONCILED',orderId:'prior-order-'+n});
 for(let n=0;n<5;n++)x.snapshot.orders.push({order_id:'prior-order-'+n,client_order_id:'prior-'+n,ticker:'OLD-ROUND-'+n,fill_count_fp:'1.00',status:'executed'});
 for(let n=0;n<5;n++)x.snapshot.fills.push({fill_id:'prior-fill-'+n,order_id:'prior-order-'+n,ticker:'OLD-ROUND-'+n,count_fp:'1.00',yes_price_dollars:'0.40',fee_cost:'0',created_time:new Date(Date.now()-1000).toISOString()});
 for(let n=0;n<5;n++)x.snapshot.positions.push({ticker:'OLD-ROUND-'+n,position_fp:'1.00'});
 await assert.rejects(submitIntent(x),/POSITION_LIMIT/);
 assert.equal(x.stats().calls,0);
});

test('Pro Scalper live entry uses the owner-configured amount instead of the $1 trial cap',async()=>{
 const order=setup();
 Object.assign(order.state.limits,{orderCents:10000,entryAmountCents:2500,dailyCents:10000,lossCents:10000,exposureCents:10000});
 order.quote.upAsk=50;order.quote.upBid=49;
 const placed=await submitIntent(order);
 assert.equal(placed.qty,41);
 assert.equal(placed.reserve,2460);
});

test('trial entry refuses spending above $5 with a legacy higher daily limit',async()=>{
 const state=initialState();
 state.enabled=true;
 state.stopped=false;
 state.limits.dailyCents=1000;
 const account=snapshot(),now=account.at,day=new Date(now).toISOString().slice(0,10);
 state.spent[day]=450;
 let writes=0,submissions=0;
 await assert.rejects(submitIntent({
  state,snapshot:account,trialCaps:true,now,clock:()=>now,
  signal:{ticker:'BTC-ROUND',action:'BUY UP',at:now},
  quote:{ticker:'BTC-ROUND',at:now,expiresAt:now+120000,upAsk:50,upBid:49},
  checkStopped:async()=>false,persist:async()=>{writes++;},
  client:{create:async()=>{submissions++;}}
 }),/SPENDING_LIMIT/);
 assert.equal(writes,0);
 assert.equal(submissions,0);
 assert.equal(state.spent[day],450);
 assert.deepEqual(state.intents,[]);
});

test('deployment release evidence must be complete, fresh and build-specific',async()=>{
 const {evaluateReleaseEvidence}=await import('../netlify/functions/lib/kalshi-release-gate.mjs');
 const {REQUIRED_CHECKS}=await import('../src/live-execution.mjs');
 const now=Date.now(),commit='verified-build';
 const evidence={at:now,commit,checks:Object.fromEntries(REQUIRED_CHECKS.map(check=>[check,true]))};
 const evaluate=(build=commit,at=now)=>evaluateReleaseEvidence(JSON.stringify(evidence),build,at);
 assert.equal(evaluate().canTrade,true);
 assert.equal(evaluate('other-build').canTrade,false);
 assert.equal(evaluate(commit,now+3600001).canTrade,false);
 delete evidence.checks.emergencyCancellation;
 assert.equal(evaluate().canTrade,false);
});


test('KaiBot finite $100 risk ceilings reject legacy unlimited order settings',async()=>{
 assert.deepEqual(HARD_RISK_CAPS,{orderCents:10000,dailyCents:10000,lossCents:10000,maxPositions:5,exposureCents:10000});
 const order=setup();Object.assign(order.state.limits,{orderCents:10000,entryAmountCents:10000,dailyCents:10000,lossCents:10000,exposureCents:10000,maxPositions:5});
 order.quote.upAsk=95;order.quote.upBid=94;
 const placed=await submitIntent(order);assert.equal(placed.qty,95);assert.equal(placed.reserve,9975);
 const daily=setup();Object.assign(daily.state.limits,{orderCents:10000,entryAmountCents:10000,dailyCents:10000,lossCents:10000,maxPositions:5});
 daily.state.spent[new Date(daily.snapshot.at).toISOString().slice(0,10)]=9500;
 await assert.rejects(submitIntent(daily),/SPENDING_LIMIT/);
 assert.equal(daily.stats().calls,0);
});

test('manual position snapshot joins live and archived fills for open markets',async()=>{
 const requests=[],historical={fill_id:'old-fill',ticker:'BTC-ROUND',side:'yes',action:'buy',count_fp:'1.00'};
 const live={fill_id:'new-fill',ticker:'BTC-ROUND',side:'yes',action:'buy',count_fp:'2.00'};
 const client=kalshiClient(credentials,{fetchImpl:async url=>{
  const parsed=new URL(url);requests.push(parsed.pathname);
  if(parsed.pathname.endsWith('/positions'))return {ok:true,json:async()=>({market_positions:[{ticker:'BTC-ROUND',position_fp:'3.00'}]})};
  if(parsed.pathname.endsWith('/historical/fills'))return {ok:true,json:async()=>({fills:[historical]})};
  if(parsed.pathname.endsWith('/portfolio/fills'))return {ok:true,json:async()=>({fills:[live]})};
  if(parsed.pathname.endsWith('/orders'))return {ok:true,json:async()=>({orders:[]})};
  throw Error('unexpected endpoint '+parsed.pathname);
 }});
 const result=await client.positionSnapshot();
 assert.equal(result.complete,true);
 assert.equal(result.fills.length,2);
 assert.deepEqual(result.fills.map(x=>x.fill_id).sort(),['new-fill','old-fill']);
 assert.ok(requests.includes('/trade-api/v2/historical/fills'));
 assert.ok(requests.includes('/trade-api/v2/portfolio/fills'));
 assert.ok(requests.every(path=>!path.endsWith('/settlements')&&!path.endsWith('/balance')));
});


test('reconcile automatically recognizes a fully filled manual Kalshi exit from archived evidence',()=>{
 const state=initialState(),ticker='KXBTC15M-TEST';
 state.intents=[{id:'bot-entry',ticker,side:'up',action:'buy',qty:1,status:'RECONCILED',filled:1,orderId:'entry-order',source:'pro-scalper'}];
 const snap={...snapshot(),positions:[],orders:[
  {order_id:'entry-order',client_order_id:'bot-entry',ticker,status:'executed',fill_count_fp:'1.00'},
  {order_id:'manual-exit-order',client_order_id:'manual-exit-client',ticker,status:'executed',fill_count_fp:'1.00'}
 ],fills:[
  {fill_id:'entry-fill',order_id:'entry-order',ticker,action:'buy',side:'yes',count_fp:'1.00',yes_price_dollars:'0.50',fee_cost:'0.00',created_time:new Date(Date.now()-60000).toISOString()},
  {fill_id:'manual-exit-fill',order_id:'manual-exit-order',ticker,action:'sell',side:'yes',count_fp:'1.00',yes_price_dollars:'0.60',fee_cost:'0.00',created_time:new Date(Date.now()-30000).toISOString()}
 ]};
 const result=reconcile(state,snap);
 assert.equal(state.intents.length,2);
 assert.equal(state.intents[1].manualExit,true);
 assert.equal(state.intents[1].status,'RECONCILED');
 assert.equal(accountRisk(state,snap).open.length,0);
 assert.equal(result.positions.get(ticker),undefined);
});

test('Pro Scalper locks the first direction for a round and preserves terminal exits',async()=>{
 const {recordScalperEvent}=await import('../src/live-execution.mjs');
 const state={scalperEvents:{}},base={ticker:'KXBTC15M-ROUND-1',side:'down',stage:'entry',action:'BUY',entry:60,at:1000,expiresAt:901000};
 assert.equal(recordScalperEvent(state,base,1001).status,'RECORDED');
 assert.equal(recordScalperEvent(state,{...base,side:'up',entry:43,at:1100},1101).status,'ROUND_DIRECTION_LOCKED');
 assert.equal(state.scalperEvents['entry:'+base.ticker].side,'down');
 assert.equal(recordScalperEvent(state,{...base,stage:'exit',action:'HOLD',exitBid:55,at:1200},1201).status,'RECORDED');
 assert.equal(recordScalperEvent(state,{...base,stage:'exit',action:'TAKE PROFIT',exitBid:70,at:1300},1301).status,'RECORDED');
 assert.equal(recordScalperEvent(state,{...base,stage:'exit',action:'HOLD',exitBid:69,at:1400},1401).status,'TERMINAL_EXIT_PRESERVED');
 assert.equal(state.scalperEvents['exit:'+base.ticker].action,'TAKE PROFIT DOWN');
 assert.equal(recordScalperEvent(state,{...base,side:'up',stage:'exit',action:'SELL FAST',exitBid:40,at:1500},1501).status,'EXIT_DOES_NOT_MATCH_LOCKED_ENTRY');
});

test('custom entry budget sizes contract quantity and preserves finite risk caps',async()=>{
 const order=setup();
 order.state.limits.orderCents=10000;order.state.limits.entryAmountCents=2000;
 order.state.limits.dailyCents=10000;order.state.limits.lossCents=10000;order.state.limits.exposureCents=10000;
 order.quote.upAsk=50;order.quote.upBid=49;
 const intent=await submitIntent(order);
 assert.equal(intent.qty,33);
 assert.ok(intent.reserve<=2000);
 assert.equal(order.stats().calls,1);
});
