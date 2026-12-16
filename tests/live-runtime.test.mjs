import test from 'node:test';import assert from 'node:assert/strict';
import {liveRepository} from '../netlify/functions/lib/live-state.mjs';
import {initialState,reconcile,reconcileManualExit,submitIntent,validateLimits} from '../src/live-execution.mjs';
import {accountRisk,confirmedTradeHistory} from '../src/live-accounting.mjs';
import {runLiveCycle} from '../src/live-cycle.mjs';
import {createLiveControl} from '../netlify/functions/kalshi-live-control.mjs';
function database(){const values=new Map();let version=0;return {async get(k){return structuredClone(values.get(k)?.data??null);},async getWithMetadata(k){return structuredClone(values.get(k)||null);},async setJSON(k,v,o={}){const old=values.get(k);if(o.onlyIfNew&&old||o.onlyIfMatch&&o.onlyIfMatch!==old?.etag)return {modified:false};const etag=String(++version);values.set(k,{data:structuredClone(v),etag});return {modified:true,etag};}};}
const id='owner1234';
async function started(){const db=database(),repo=liveRepository(db,id),session=await repo.acquire();session.state.enabled=true;session.state.stopped=false;await session.persist(session.state);await repo.startFence(null);await session.release();return {db,repo};}
function exchange(){let pos=0,balance=1000,orders=[],fills=[],cancelCalls=0;return {async snapshot(){return structuredClone({at:Date.now(),complete:true,balanceCents:balance,orders,fills,positions:pos?[{ticker:'BTC-ROUND',position_fp:pos.toFixed(2)}]:[],settlements:[]});},async create(o){const price=Number(o.price),qty=Number(o.count),isBuy=!o.reduce_only;pos+=o.side==='bid'?qty:-qty;balance+=isBuy?-price*100*qty-1:price*100*qty-1;const oid='order'+orders.length;orders.push({order_id:oid,client_order_id:o.client_order_id,ticker:o.ticker,status:'executed',fill_count_fp:qty.toFixed(2)});const fillSide=((o.side==='bid')===isBuy)?'yes':'no';fills.push({fill_id:'f'+fills.length,order_id:oid,ticker:o.ticker,side:fillSide,action:isBuy?'buy':'sell',count_fp:qty.toFixed(2),yes_price_dollars:o.price,no_price_dollars:(1-Number(o.price)).toFixed(4),fee_cost:'0.01',created_time:new Date().toISOString()});return {order_id:oid};},async cancel(){cancelCalls++;},count:()=>orders.length,cancels:()=>cancelCalls};}
const quote=bid=>({ticker:'BTC-ROUND',upAsk:bid+1,upBid:bid,downAsk:100-bid,downBid:99-bid,at:Date.now(),expiresAt:Date.now()+120000});
const signals=async()=>[{ticker:'BTC-ROUND',action:'BUY UP',at:Date.now()}];
test('atomic lease allows only one worker and retains crash lock',async()=>{const db=database(),a=liveRepository(db,id),b=liveRepository(db,id);const results=await Promise.allSettled([a.acquire(),b.acquire()]);assert.equal(results.filter(x=>x.status==='fulfilled').length,1);await assert.rejects(a.acquire(),/EXECUTION_BUSY/);await results.find(x=>x.status==='fulfilled').value.release();const again=await b.acquire();await again.release();});
test('compare-and-swap start cannot erase a concurrent stop',async()=>{const {repo}=await started();const old=await repo.fence();await repo.stop();await assert.rejects(repo.startFence(old),/STOP_CHANGED/);assert.equal(await repo.stopped(),true);});
test('automatic entry then profit exit uses actual fills and leaves account flat',async()=>{const {repo}=await started(),client=exchange();const result=await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});assert.equal(result.status,'ENTRY_SUBMITTED');const exit=await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(65),canTrade:true});assert.equal(exit.status,'EXIT_SUBMITTED');assert.equal(client.count(),2);assert.deepEqual((await client.snapshot()).positions,[]);const stored=(await repo.read()).state;assert.equal(stored.intents[1].action,'sell');assert.equal(stored.intents[1].status,'RECONCILED');});
test('automatic stop-loss exit fires below actual fill including entry fee',async()=>{const {repo}=await started(),client=exchange();await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});const result=await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(40),canTrade:true});assert.equal(result.reason,'STOP_LOSS');assert.equal(accountRisk((await repo.read()).state,await client.snapshot()).dailyLossCents,12);});
test('a concurrent STOP during POST drains the worker and prevents another entry',async()=>{const {repo}=await started(),client=exchange(),create=client.create;client.create=async order=>{await repo.stop();return create(order);};await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});assert.equal((await repo.read()).state.stopped,true);assert.equal(await repo.stopped(),true);await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});assert.equal(client.count(),1);});
test('partial fills reconcile fractional quantities without inventing a full position',()=>{const s=initialState();s.intents=[{id:'i',ticker:'BTC-ROUND',side:'up',action:'buy',qty:1,status:'AWAITING_RECONCILIATION'}];const snap={complete:true,at:Date.now(),balanceCents:100,orders:[{client_order_id:'i',order_id:'o',ticker:'BTC-ROUND',fill_count_fp:'0.50',status:'canceled'}],fills:[{fill_id:'f',order_id:'o',ticker:'BTC-ROUND',count_fp:'0.50',yes_price_dollars:'0.5',fee_cost:'0.01',created_time:new Date().toISOString()}],positions:[{ticker:'BTC-ROUND',position_fp:'0.50'}],settlements:[]};reconcile(s,snap);assert.equal(s.intents[0].filled,.5);assert.equal(accountRisk(s,snap).openCostCents,26);});
test('settlement closes only matching exposure and accounts for loss',async()=>{const {repo}=await started(),client=exchange();await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});const state=(await repo.read()).state,snap=await client.snapshot();snap.positions=[];snap.settlements=[{ticker:'BTC-ROUND',market_result:'no',yes_count_fp:'1.00',no_count_fp:'0.00',revenue:0,fee_cost:'0.00',settled_time:new Date().toISOString()}];reconcile(state,snap);const risk=accountRisk(state,snap);assert.equal(risk.open.length,0);assert.equal(risk.dailyLossCents,51);snap.settlements[0].revenue=100;assert.throws(()=>reconcile(state,snap),/CONFLICTING_CACHED_SETTLEMENTS/);});
test('missing fees prevents an invented net P/L',async()=>{const {repo}=await started(),client=exchange();await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});const s=(await repo.read()).state,snap=await client.snapshot();delete snap.fills[0].fee_cost;assert.throws(()=>accountRisk(s,snap),/MISSING_FILL_FEES/);});
test('daily loss budget reserves open cost and blocks entry before network',async()=>{const state=initialState();state.enabled=true;state.stopped=false;state.limits.lossCents=50;let called=false;await assert.rejects(submitIntent({state,client:{create:async()=>{called=true}},persist:async()=>{},checkStopped:async()=>false,snapshot:await exchange().snapshot(),signal:(await signals())[0],quote:quote(49)}),/DAILY_LOSS_LIMIT/);assert.equal(called,false);});
test('owner authorization and same-origin checks precede control mutations',async()=>{let runtimeCalls=0;const denied=createLiveControl({getOwner:async()=>{throw Object.assign(Error('Owner access required'),{status:403})},getRuntime:async()=>{runtimeCalls++}});assert.equal((await denied(new Request('https://site.test/control'))).status,403);assert.equal(runtimeCalls,0);const {repo}=await started();const allowed=createLiveControl({getOwner:async()=>({id}),getRuntime:async()=>({repo})});const res=await allowed(new Request('https://site.test/control',{method:'POST',headers:{origin:'https://evil.test','content-type':'application/json'},body:JSON.stringify({action:'stop'})}));assert.equal(res.status,403);assert.equal(await repo.stopped(),false);});
test('manual START requires confirmation but does not require release evidence',async t=>{
 const previous=process.env.KALSHI_LIVE_OWNER_ID;
 t.after(()=>{if(previous===undefined)delete process.env.KALSHI_LIVE_OWNER_ID;else process.env.KALSHI_LIVE_OWNER_ID=previous;});
 process.env.KALSHI_LIVE_OWNER_ID=id;
 const db=database(),repo=liveRepository(db,id);
 const handler=createLiveControl({getOwner:async()=>({id}),getRuntime:async()=>({repo,db}),getRelease:()=>{throw Error('Release evidence must not be read for START');}});
 const call=body=>handler(new Request('https://site.test/control',{method:'POST',headers:{origin:'https://site.test','content-type':'application/json'},body:JSON.stringify(body)}));
 assert.equal((await call({action:'start',canTrade:true})).status,409);
 assert.equal(await repo.stopped(),true);
 const armed=await call({action:'start',confirmation:'START_REAL_MONEY_WITH_LIMITS'});
 assert.equal(armed.status,200);assert.equal((await armed.json()).status,'ARMED_WAITING');
 const result=await runLiveCycle({repo,client:{snapshot:async()=>{throw Error('KALSHI_HTTP_401');}},canTrade:true,waitForDependencies:true});
 assert.deepEqual(result,{status:'ARMED_WAITING',reason:'KALSHI_HTTP_401'});
 assert.equal(await repo.stopped(),false);
 assert.equal((await (await call({action:'stop'})).json()).cancelled,true);
 assert.equal(await repo.stopped(),true);
});
test('owner ledgers and stop fences are isolated',async()=>{const db=database(),a=liveRepository(db,'owner1234'),b=liveRepository(db,'owner5678');const sa=await a.acquire();sa.state.spent.today=100;await sa.persist(sa.state);await a.stop();assert.deepEqual((await b.read()).state.spent,{});const sb=await b.acquire();await sb.release();await sa.release();});
test('failed durable reservation never calls the exchange',async()=>{const state=initialState();state.enabled=true;state.stopped=false;let called=false;await assert.rejects(submitIntent({state,client:{create:async()=>{called=true}},persist:async()=>{throw Error('STORAGE_FAILED')},checkStopped:async()=>false,snapshot:await exchange().snapshot(),signal:(await signals())[0],quote:quote(49)}),/STORAGE_FAILED/);assert.equal(called,false);});
test('terminal fill evidence survives disappearance from active exchange history',async()=>{const {repo}=await started(),client=exchange();await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});const state=(await repo.read()).state,snap=await client.snapshot();snap.orders=[];snap.fills=[];reconcile(state,snap);assert.equal(accountRisk(state,snap).openCostCents,51);});

test('missing exit quote pauses entries without permanently disabling monitoring',async()=>{const {repo}=await started(),client=exchange();await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});const result=await runLiveCycle({repo,client,signals,quoteFor:async()=>null,canTrade:true});assert.equal(result.status,'EXIT_QUOTE_UNAVAILABLE');assert.equal(result.retryRequired,true);assert.equal(client.count(),1);assert.equal((await repo.read()).state.enabled,true);assert.equal(await repo.stopped(),false);const recovered=await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(65),canTrade:true});assert.equal(recovered.status,'EXIT_SUBMITTED');assert.equal(client.count(),2);});

test('fractional fills tolerate floating-point addition without hiding material discrepancies',()=>{const make=(reported,position)=>({complete:true,at:Date.now(),balanceCents:100,orders:[{client_order_id:'i',order_id:'o',ticker:'BTC-ROUND',fill_count_fp:String(reported),status:'canceled'}],fills:[{fill_id:'f1',order_id:'o',count_fp:'0.1'},{fill_id:'f2',order_id:'o',count_fp:'0.2'}],positions:[{ticker:'BTC-ROUND',position_fp:String(position)}],settlements:[]});const state=()=>({...initialState(),intents:[{id:'i',ticker:'BTC-ROUND',side:'up',action:'buy',qty:1,status:'AWAITING_RECONCILIATION'}]});assert.doesNotThrow(()=>reconcile(state(),make(.3,.3)));assert.throws(()=>reconcile(state(),make(.31,.3)),/FILL_COUNT_MISMATCH/);assert.throws(()=>reconcile(state(),make(.3,.31)),/POSITION_MISMATCH/);});

test('temporary exchange quote outage does not disable monitoring or open another trade',async()=>{const {repo}=await started(),client=exchange();await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});const unavailable=await runLiveCycle({repo,client,signals,quoteFor:async()=>{throw Error('KALSHI_HTTP_503')},canTrade:true});assert.equal(unavailable.status,'EXIT_QUOTE_UNAVAILABLE');assert.equal((await repo.read()).state.enabled,true);assert.equal(client.count(),1);const recovered=await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(65),canTrade:true});assert.equal(recovered.status,'EXIT_SUBMITTED');});
test('quote authentication failures fail closed rather than silently retrying',async()=>{const {repo}=await started(),client=exchange();await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});await assert.rejects(runLiveCycle({repo,client,signals,quoteFor:async()=>{throw Error('KALSHI_HTTP_401')},canTrade:true}),/KALSHI_HTTP_401/);assert.equal(await repo.stopped(),true);});

test('invalid exit bid never poisons trailing peak or permits another entry',async()=>{const {repo}=await started(),client=exchange();await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});const invalid={...quote(65),upBid:NaN};const r=await runLiveCycle({repo,client,signals,quoteFor:async()=>invalid,canTrade:true});assert.equal(r.status,'EXIT_QUOTE_UNAVAILABLE');assert.equal(client.count(),1);assert.equal((await repo.read()).state.enabled,true);assert.equal((await repo.read()).state.peaks?.['BTC-ROUND'],undefined);const recovered=await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(65),canTrade:true});assert.equal(recovered.status,'EXIT_SUBMITTED');});

test('stale or mismatched exit quote cannot update peaks or submit an order',async()=>{for(const bad of [{...quote(65),ticker:'OTHER-ROUND'},{...quote(65),at:Date.now()-30000}]){const {repo}=await started(),client=exchange();await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});const r=await runLiveCycle({repo,client,signals,quoteFor:async()=>bad,canTrade:true});assert.equal(r.status,'EXIT_QUOTE_UNAVAILABLE');assert.equal(client.count(),1);assert.equal((await repo.read()).state.peaks?.['BTC-ROUND'],undefined);}}
);

// Release gating must not be defeated by browser or deployment environment flags.
test('production release gate stays closed without exchange certification',async()=>{const {releaseStatus,RELEASE_BLOCKERS}=await import('../netlify/functions/lib/kalshi-release-gate.mjs');const result=releaseStatus();assert.equal(result.canTrade,false);assert.equal(result.liveOrdersEnabled,false);assert.equal(result.failures.length,7);assert.deepEqual(result.failures,[...RELEASE_BLOCKERS]);});

test('wide spreads block entry but never suppress a reduce-only risk exit',async()=>{
 const {repo}=await started(),client=exchange();
 await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});
 const result=await runLiveCycle({repo,client,signals,quoteFor:async()=>({...quote(30),upAsk:70}),canTrade:true});
 assert.equal(result.reason,'STOP_LOSS');assert.equal(client.count(),2);assert.deepEqual((await client.snapshot()).positions,[]);
});
test('trailing thresholds are configurable and invalid limits are rejected',async()=>{
 const {exitAction,validateLimits}=await import('../src/live-execution.mjs');
 const p={entryCents:50,peakCents:60,bidCents:57,profitPct:50,stopPct:10};
 assert.equal(exitAction({...p,trailPct:4,trailActivationPct:5}),'TRAILING_EXIT');
 assert.equal(exitAction({...p,trailPct:10,trailActivationPct:5}),null);
 assert.throws(()=>validateLimits({...initialState().limits,trailPct:-1}),/INVALID_LIMIT/);
});

test('previously verified fills cannot silently change cost or fee',async()=>{
 const {repo}=await started(),client=exchange();await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});
 for(const field of ['fee_cost','yes_price_dollars','created_time']){
  const state=(await repo.read()).state,snap=await client.snapshot();snap.fills[0][field]='changed';
  assert.throws(()=>reconcile(state,snap),/CONFLICTING_CACHED_FILLS/);
 }
});
test('economic evidence tolerates object property ordering but rejects altered terminal orders',async()=>{
 const {repo}=await started(),client=exchange();await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});
 const state=(await repo.read()).state,snap=await client.snapshot();snap.fills[0]=Object.fromEntries(Object.entries(snap.fills[0]).reverse());reconcile(state,snap);
 snap.orders[0].fill_count_fp='0.00';assert.throws(()=>reconcile(state,snap),/CONFLICTING_CACHED_ORDERS/);
});
test('fractional settlement tolerates binary floating point without tolerating wrong exposure',()=>{
 const {settlementFor}=accounting;
 const snapshot={settlements:[{ticker:'BTC-ROUND',yes_count_fp:'0.30',no_count_fp:'0.00',market_result:'yes',revenue:30,settled_time:new Date().toISOString()}]};
 assert.ok(settlementFor(snapshot,'BTC-ROUND',.1+.2));assert.throws(()=>settlementFor(snapshot,'BTC-ROUND',.31),/SETTLEMENT_MISMATCH/);
});
import * as accounting from '../src/live-accounting.mjs';
import {runDemoLifecycle} from '../netlify/functions/lib/kalshi-demo-lifecycle.mjs';
test('demo lifecycle uses real execution reconciliation and never resubmits an ambiguous order',async()=>{
 const db=database(),repo=liveRepository(db,'demo-owner'),client=exchange();let calls=0;
 client.create=async()=>{calls++;throw Error('timeout')};
 const args={repo,client,findMarket:async()=>({ticker:'BTC-ROUND'}),quoteFor:async()=>quote(49),commit:'test'};
 const result=await runDemoLifecycle(args);assert.equal(result.status,'DEMO_LIFECYCLE_FAILED');assert.match(result.error,/OUTCOME_UNKNOWN/);
 await runDemoLifecycle(args);assert.equal(calls,1);
});
test('demo lifecycle requires actual exit fills before reporting a round trip',async()=>{
 const db=database(),repo=liveRepository(db,'demo-owner'),client=exchange();
 const args={repo,client,findMarket:async()=>({ticker:'BTC-ROUND'}),quoteFor:async()=>quote(49),commit:'test'};
 assert.equal((await runDemoLifecycle(args)).status,'DEMO_ENTRY_RECONCILED');
 assert.equal((await runDemoLifecycle(args)).upRoundTripVerified,undefined);
 assert.equal((await runDemoLifecycle(args)).upRoundTripVerified,true);
});

test('live quote parser rejects malformed, stale, and closed books',async()=>{
 const {parseLiveQuote}=await import('../netlify/functions/lib/live-runtime.mjs');
 const at=100000,ticker='BTC-ROUND';
 const market={ticker,status:'active',close_time:new Date(at+20000).toISOString(),yes_ask:50,yes_bid:49,no_ask:51,no_bid:50};
 assert.equal(parseLiveQuote(market,ticker,at,at+100).upBid,49);
 for(const bad of [{yes_bid:null},{yes_bid:''},{yes_bid:false},{yes_bid:70},{close_time:'invalid'}]){
  assert.equal(parseLiveQuote({...market,...bad},ticker,at,at+100),null);
 }
 assert.equal(parseLiveQuote(market,ticker,at,at+10001),null);
 assert.equal(parseLiveQuote({...market,close_time:new Date(at+50).toISOString()},ticker,at,at+100),null);
});

test('champion routing holds confirmed exposure, ignores a wrong-side exit, then closes reduce-only',async()=>{
 const {repo}=await started(),client=exchange();
 let action='BUY UP';
 const championSignals=async()=>[{ticker:'BTC-ROUND',action,at:Date.now(),entryReference:50}];
 const tick=bid=>runLiveCycle({repo,client,signals:championSignals,quoteFor:async()=>quote(bid),canTrade:true,championMode:true});
 assert.equal((await tick(49)).status,'ENTRY_SUBMITTED');
 action='HOLD UP';
 assert.equal((await tick(55)).status,'MONITORING');
 action='SELL FAST DOWN';
 assert.equal((await tick(55)).status,'MONITORING');
 action='TAKE PROFIT UP';
 assert.equal((await tick(65)).status,'EXIT_SUBMITTED');
 assert.equal(client.count(),2);
 assert.deepEqual((await client.snapshot()).positions,[]);
});

test('champion Demo round trip requires a real matching entry and exit decision',async()=>{
 const {repo}=await started(),client=exchange();
 let signal=null,bid=49,discoveries=0;
 const run=()=>runDemoLifecycle({
  repo,client,championSignals:async()=>signal?[{ticker:'BTC-ROUND',action:signal,entryReference:50,at:Date.now()}]:[],
  quoteFor:async()=>quote(bid),
  findMarket:async(excluded,ticker)=>{discoveries++;assert.equal(ticker,'BTC-ROUND');return {ticker};}
 });
 assert.equal((await run()).status,'DEMO_WAITING_FOR_CHAMPION_ENTRY');
 assert.equal(discoveries,0);
 signal='BUY UP';
 assert.equal((await run()).status,'DEMO_ENTRY_RECONCILED');
 signal='HOLD UP';
 assert.equal((await run()).status,'DEMO_WAITING_FOR_CHAMPION_EXIT');
 signal='TAKE PROFIT UP';bid=65;
 assert.equal((await run()).status,'DEMO_EXIT_RECONCILED');
 assert.equal((await run()).status,'DEMO_CHAMPION_ROUND_TRIP_VERIFIED');
 assert.equal(client.count(),2);
});

test('live controls report capped legacy limits and reject an over-cap configuration',async()=>{
 const state=initialState();
 state.limits.lossCents=500;
 const repo={read:async()=>({state}),stopped:async()=>true,acquire:async()=>({state,
  persist:async()=>assert.fail('over-cap settings must not persist'),release:async()=>{}})};
 const control=createLiveControl({getOwner:async()=>({id}),getRuntime:async()=>({repo,db:{get:async()=>null}})});
 const url='https://site.test/control';
 assert.equal((await (await control(new Request(url))).json()).limits.lossCents,300);
 const response=await control(new Request(url,{method:'POST',headers:{origin:'https://site.test','content-type':'application/json'},
  body:JSON.stringify({action:'configure',limits:state.limits})}));
 assert.equal(response.status,400);
 assert.equal(state.limits.lossCents,500);
});

test('authenticated reconciliation records a server-build receipt even when START is blocked',async()=>{
 const {repo}=await started();
 const receipts=new Map();
 const client=exchange();
 const commit='7999e89e7326c25c90cd6edfb9ae1f1c10aeb822';
 const control=createLiveControl({
  getOwner:async()=>({id}),
  getRuntime:async()=>({repo,client:async()=>client,db:{setJSON:async(key,value)=>receipts.set(key,value)}}),
  getCommit:()=>commit,
  getRelease:()=>({canTrade:false})
 });
 const response=await control(new Request('https://site.test/control',{
  method:'POST',
  headers:{origin:'https://site.test','content-type':'application/json'},
  body:JSON.stringify({action:'reconcile',commit:'untrusted-browser-build'})
 }));
 assert.equal(response.status,200);
 assert.equal((await response.json()).canTrade,false);
 const receipt=receipts.get('release-receipts/'+id+'/'+commit+'/authentication');
 assert.equal(receipt.commit,commit);
 assert.equal(receipt.test,'production-authenticated-account-snapshot');
 assert.equal(receipt.verified,true);
 assert.ok(Number.isFinite(receipt.at));
});

test('expanded live order sizing respects the selected maximum and available balance',async()=>{
 const state=initialState();state.enabled=true;state.stopped=false;
 state.limits={...state.limits,unlimitedBudgets:true,orderCents:20000};
 const client=exchange();const snapshot=await client.snapshot();
 const intent=await submitIntent({state,client,persist:async()=>{},checkStopped:async()=>false,
  snapshot,signal:(await signals())[0],quote:quote(49)});
 assert.equal(intent.qty,16);
 assert.equal(intent.reserve,960);
 assert.throws(()=>validateLimits({...state.limits,orderCents:20001}),/LIMIT_OUT_OF_RANGE/);
});

test('unlimited budget mode ignores inactive daily spend and loss fields',()=>{
 const limits={...initialState().limits,orderCents:500,dailyCents:500,lossCents:1000,unlimitedBudgets:true};
 assert.equal(validateLimits(limits).orderCents,500);
 assert.throws(()=>validateLimits({...limits,unlimitedBudgets:false}),/LIMIT_OUT_OF_RANGE/);
});

test('settled manual exit matches exchange fills before clearing reconciliation',async()=>{
 const {repo}=await started(),client=exchange();
 await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});
 const state=(await repo.read()).state,snapshot=await client.snapshot(),now=Date.parse(snapshot.fills[0].created_time)+3000;
 snapshot.at=now;snapshot.positions=[];
 state.intents.push({id:'unfilled-exit',orderId:'unfilled-exit-order',ticker:'BTC-ROUND',side:'up',action:'sell',qty:1,status:'RECONCILED',filled:0,at:now-2500});
 snapshot.orders.push({order_id:'unfilled-exit-order',client_order_id:'unfilled-exit',ticker:'BTC-ROUND',status:'canceled',fill_count_fp:'0.00'});
 snapshot.orders.push({order_id:'external',ticker:'BTC-ROUND',status:'executed',fill_count_fp:'1.00'});
 snapshot.fills.push({fill_id:'external-fill',order_id:'external',ticker:'BTC-ROUND',count_fp:'1.00',action:'sell',side:'yes',outcome_side:'no',
  book_side:'ask',yes_price_dollars:'0.60',fee_cost:'0.01',created_time:new Date(now-2000).toISOString()});
 snapshot.settlements=[{ticker:'BTC-ROUND',yes_count_fp:'1.00',no_count_fp:'1.00',market_result:'no',revenue:0,
  fee_cost:'0.00',settled_time:new Date(now-1000).toISOString()}];
 let mismatch;
 assert.throws(()=>reconcile(state,snapshot,now),error=>{mismatch=error.settlementMismatch;return error.message==='SETTLEMENT_MISMATCH';});
 const wrong=structuredClone(snapshot);wrong.fills[1].side='no';
 assert.equal(reconcileManualExit(state,wrong,mismatch,now),false);
 assert.equal(state.intents.length,2);
 assert.equal(reconcileManualExit(state,snapshot,mismatch,now),true);
 assert.equal(state.intents[2].manualExit,true);
 assert.equal(state.intents[2].status,'RECONCILED');
 assert.ok(Math.abs(confirmedTradeHistory(state,now)[0].netCents-8)<1e-7);
 assert.equal(accountRisk(state,snapshot,now).open.length,0);
 const later={...snapshot,at:now+1000,orders:snapshot.orders.filter(order=>order.order_id!=='external'),
  fills:snapshot.fills.filter(fill=>fill.order_id!=='external')};
 reconcile(state,later,now+1000);
 assert.equal(accountRisk(state,later,now+1000).open.length,0);
});

test('Start Live does not run historical settlement reconciliation as a hidden startup gate',async()=>{
 const {repo,db}=await started();
 await repo.stop();
 const session=await repo.acquire();
 session.state.enabled=false;session.state.stopped=true;session.state.failure='SETTLEMENT_MISMATCH';
 await session.persist(session.state);await session.release();
 const prior=process.env.KALSHI_LIVE_OWNER_ID;
 process.env.KALSHI_LIVE_OWNER_ID=id;
 try{
  const control=createLiveControl({getOwner:async()=>({id}),getCommit:()=>null,
   getRuntime:async()=>({repo,db,client:async()=>({snapshot:async()=>({complete:false,at:Date.now(),
    balanceCents:1000,orders:[],fills:[],positions:[],settlements:[]})})})});
  const result=await control(new Request('https://example.com/live',{method:'POST',
   headers:{origin:'https://example.com','content-type':'application/json'},
   body:JSON.stringify({action:'start',confirmation:'START_REAL_MONEY_WITH_LIMITS'})}));
  assert.equal(result.status,200);
  assert.equal((await result.json()).enabled,true);
  assert.equal(await repo.stopped(),false);
  assert.equal((await repo.read()).state.failure,null);
 }finally{
  if(prior===undefined)delete process.env.KALSHI_LIVE_OWNER_ID;
  else process.env.KALSHI_LIVE_OWNER_ID=prior;
 }
});

test('manual protection START accepts direct Kalshi buys with no KaiBot entry intents',async t=>{
 const previous=process.env.KALSHI_LIVE_OWNER_ID;
 t.after(()=>{if(previous===undefined)delete process.env.KALSHI_LIVE_OWNER_ID;else process.env.KALSHI_LIVE_OWNER_ID=previous;});
 process.env.KALSHI_LIVE_OWNER_ID=id;
 const db=database(),repo=liveRepository(db,id),session=await repo.acquire();
 const now=Date.now();session.state.enabled=false;session.state.stopped=true;await session.persist(session.state);await session.release();
 const client={async snapshot(){return {complete:true,at:Date.now(),balanceCents:1000,orders:[],settlements:[],
  positions:[{ticker:'KXBTC15M-TEST',position_fp:'2.00',exchange_index:2,subaccount_number:1}],
  fills:[{fill_id:'manual-buy',order_id:'manual-buy-order',ticker:'KXBTC15M-TEST',side:'yes',action:'buy',
   count_fp:'2.00',yes_price_dollars:'0.5000',no_price_dollars:'0.5000',fee_cost:'0.0200',created_time:new Date(now-1000).toISOString()}]};}};
 const handler=createLiveControl({getOwner:async()=>({id}),getRuntime:async()=>({repo,db,client:async()=>client})});
 const response=await handler(new Request('https://site.test/control',{method:'POST',headers:{origin:'https://site.test','content-type':'application/json'},
  body:JSON.stringify({action:'protect-start',confirmation:'START_POSITION_PROTECTION'})}));
 assert.equal(response.status,200);
 const result=await response.json();assert.equal(result.enabled,true);assert.equal(result.protectionOnly,true);assert.equal(result.openPositions,1);
 const state=(await repo.read()).state;assert.equal(state.intents.length,0);assert.equal(state.protectionOnly,true);
});
test('manual position protection can pre-arm before any Kalshi position exists',async t=>{
 const previous=process.env.KALSHI_LIVE_OWNER_ID;
 t.after(()=>{if(previous===undefined)delete process.env.KALSHI_LIVE_OWNER_ID;else process.env.KALSHI_LIVE_OWNER_ID=previous;});
 process.env.KALSHI_LIVE_OWNER_ID=id;
 const db=database(),repo=liveRepository(db,id),session=await repo.acquire();
 session.state.enabled=false;session.state.stopped=true;session.state.risk={open:[]};
 await session.persist(session.state);await session.release();
 const client={async positionSnapshot(){throw Error('pre-arm must not read account positions');}};
 const handler=createLiveControl({getOwner:async()=>({id}),getRuntime:async()=>({repo,db,client:async()=>client})});
 const response=await handler(new Request('https://site.test/control',{method:'POST',headers:{origin:'https://site.test','content-type':'application/json'},
  body:JSON.stringify({action:'protect-start',confirmation:'START_POSITION_PROTECTION'})}));
 assert.equal(response.status,200);
 const result=await response.json();assert.equal(result.enabled,true);assert.equal(result.protectionOnly,true);
 assert.equal(result.status,'PROTECTION_ARMED_WAITING');assert.equal(result.openPositions,0);
});

test('direct Kalshi manual fills are reconstructed without any KaiBot entry intent',async()=>{
 const {deriveManualPositions}=await import('../src/manual-position-protection.mjs');
 const now=Date.now(),snapshot={complete:true,at:now,balanceCents:1000,orders:[],settlements:[],
  positions:[{ticker:'KXBTC15M-TEST',position_fp:'2.00',exchange_index:2,subaccount_number:1}],
  fills:[{fill_id:'manual-buy-1',order_id:'manual-order-1',ticker:'KXBTC15M-TEST',side:'yes',action:'buy',
   count_fp:'2.00',yes_price_dollars:'0.5000',no_price_dollars:'0.5000',fee_cost:'0.0200',created_time:new Date(now-1000).toISOString()}]};
 const positions=deriveManualPositions(snapshot,now);
 assert.equal(positions.length,1);assert.equal(positions[0].side,'up');assert.equal(positions[0].qty,2);
 assert.equal(positions[0].costCents,102);assert.equal(positions[0].entryCents,51);
});
test('manual Kalshi position protection submits a reduce-only exit from the account fill ledger',async()=>{
 const {runManualPositionProtection}=await import('../src/manual-position-protection.mjs');
 const db=database(),repo=liveRepository(db,id),session=await repo.acquire();
 session.state.enabled=true;session.state.stopped=false;session.state.protectionOnly=true;
 await session.persist(session.state);await repo.startFence(null);await session.release();
 const now=Date.now();let position=2,created=null,orders=[],fills=[
  {fill_id:'manual-buy-1',order_id:'manual-order-1',ticker:'KXBTC15M-TEST',side:'yes',action:'buy',count_fp:'2.00',
   yes_price_dollars:'0.5000',no_price_dollars:'0.5000',fee_cost:'0.0200',created_time:new Date(now-1000).toISOString()}
 ];
 const client={
  async snapshot(){return {complete:true,at:Date.now(),balanceCents:1000,orders:structuredClone(orders),fills:structuredClone(fills),
   positions:position?[{ticker:'KXBTC15M-TEST',position_fp:position.toFixed(2),exchange_index:2,subaccount_number:1}]:[],settlements:[]};},
  async create(order){created=order;orders=[{order_id:'manual-exit-1',client_order_id:order.client_order_id,ticker:order.ticker,
   status:'executed',fill_count_fp:order.count}];fills.push({fill_id:'manual-sell-1',order_id:'manual-exit-1',ticker:order.ticker,
   side:'yes',action:'sell',count_fp:order.count,yes_price_dollars:'0.6000',no_price_dollars:'0.4000',
   fee_cost:'0.0200',created_time:new Date().toISOString()});position=0;return {order_id:'manual-exit-1'};}
 };
 const result=await runManualPositionProtection({repo,client,quoteFor:async ticker=>({ticker,at:Date.now(),expiresAt:Date.now()+60000,upBid:60,upAsk:61,downBid:39,downAsk:40})});
 assert.equal(result.status,'MANUAL_EXIT_SUBMITTED');assert.equal(result.reason,'TAKE_PROFIT');
 assert.equal(created.reduce_only,true);assert.equal(created.side,'ask');assert.equal(created.count,'2.00');assert.equal(created.exchange_index,2);assert.equal(created.subaccount,1);
 const next=await runManualPositionProtection({repo,client,quoteFor:async ticker=>({ticker,at:Date.now(),expiresAt:Date.now()+60000,upBid:60,upAsk:61,downBid:39,downAsk:40})});
 assert.equal(next.status,'NO_OPEN_KALSHI_POSITIONS');
 assert.equal((await repo.read()).state.manualProtectionPending,null);
});
test('manual Kalshi position tracker refuses to guess cost basis when account fills do not match position quantity',async()=>{
 const {deriveManualPositions}=await import('../src/manual-position-protection.mjs');
 const now=Date.now();
 assert.throws(()=>deriveManualPositions({complete:true,at:now,positions:[{ticker:'KXBTC15M-TEST',position_fp:'3.00'}],
  fills:[{fill_id:'f1',ticker:'KXBTC15M-TEST',side:'yes',action:'buy',count_fp:'2.00',yes_price_dollars:'0.5',
   no_price_dollars:'0.5',fee_cost:'0.01',created_time:new Date(now-1000).toISOString()}]},now),/MANUAL_POSITION_FILL_QUANTITY_MISMATCH/);
});


test('position-only protection can arm despite a stale bot settlement warning',async t=>{
 const previous=process.env.KALSHI_LIVE_OWNER_ID;
 t.after(()=>{if(previous===undefined)delete process.env.KALSHI_LIVE_OWNER_ID;else process.env.KALSHI_LIVE_OWNER_ID=previous;});
 process.env.KALSHI_LIVE_OWNER_ID=id;
 const db=database(),repo=liveRepository(db,id),session=await repo.acquire();
 session.state.enabled=false;session.state.stopped=true;session.state.failure='SETTLEMENT_MISMATCH';
 await session.persist(session.state);await session.release();
 const handler=createLiveControl({getOwner:async()=>({id}),getRuntime:async()=>({repo,db,client:async()=>{throw Error('must not read exchange during pre-arm');}})});
 const response=await handler(new Request('https://site.test/control',{method:'POST',headers:{origin:'https://site.test','content-type':'application/json'},
  body:JSON.stringify({action:'protect-start',confirmation:'START_POSITION_PROTECTION'})}));
 assert.equal(response.status,200);
 const result=await response.json();assert.equal(result.enabled,true);assert.equal(result.protectionOnly,true);
 assert.equal((await repo.read()).state.failure,'SETTLEMENT_MISMATCH');
 assert.equal(await repo.stopped(),false);
 assert.equal((await db.get('runner-owner',{type:'json'})).userId,id);
});

test('a failed concurrent-start fence never persists an enabled protector',async t=>{
 const previous=process.env.KALSHI_LIVE_OWNER_ID;
 t.after(()=>{if(previous===undefined)delete process.env.KALSHI_LIVE_OWNER_ID;else process.env.KALSHI_LIVE_OWNER_ID=previous;});
 process.env.KALSHI_LIVE_OWNER_ID=id;
 const db=database(),repo=liveRepository(db,id),original=repo.startFence;
 repo.startFence=async()=>{throw Error('STOP_CHANGED_DURING_START');};
 const handler=createLiveControl({getOwner:async()=>({id}),getRuntime:async()=>({repo,db})});
 const response=await handler(new Request('https://site.test/control',{method:'POST',headers:{origin:'https://site.test','content-type':'application/json'},
  body:JSON.stringify({action:'protect-start',confirmation:'START_POSITION_PROTECTION'})}));
 assert.equal(response.status,503);
 assert.equal((await repo.read()).state.enabled,false);
 assert.equal(await repo.stopped(),true);
 repo.startFence=original;
});


test('stale idle lock recovery requires stopped state, old heartbeat and no pending orders',async()=>{
 const now=Date.now(),db=database(),repo=liveRepository(db,id);
 const seed=await repo.acquire();await seed.persist(seed.state);await seed.release();
 const current=await db.getWithMetadata('owner/'+id);
 await db.setJSON('owner/'+id,{state:current.data.state,lock:{token:'stale',at:now-360000}},{onlyIfMatch:current.etag});
 const recovered=await repo.recoverStaleLock({maxAgeMs:300000,now});
 assert.deepEqual(recovered,{recovered:true,reason:'STALE_IDLE_LOCK_RECOVERED'});
 const next=await repo.acquire();await next.release();
});

test('stale lock recovery refuses active fences, fresh heartbeats and pending exits',async()=>{
 const now=Date.now();
 for(const mode of ['active-fence','fresh-heartbeat','pending-exit']){
  const db=database(),repo=liveRepository(db,id),seed=await repo.acquire();
  seed.state.enabled=false;seed.state.protectionOnly=false;
  if(mode==='pending-exit')seed.state.manualProtectionPending={ticker:'BTC-ROUND',status:'SUBMITTED'};
  await seed.persist(seed.state);await seed.release();
  const current=await db.getWithMetadata('owner/'+id);
  await db.setJSON('owner/'+id,{state:current.data.state,lock:{token:'stale',at:now-360000}},{onlyIfMatch:current.etag});
  if(mode==='active-fence')await repo.startFence(null);
  if(mode==='fresh-heartbeat')await db.setJSON('heartbeat/'+id,{at:now,result:{status:'RUNNING'}});
  const result=await repo.recoverStaleLock({maxAgeMs:300000,now});
  assert.equal(result.recovered,false,mode);
 }
});

test('fresh execution lock is never recovered',async()=>{
 const db=database(),repo=liveRepository(db,id),seed=await repo.acquire();await seed.release();
 const current=await db.getWithMetadata('owner/'+id);
 await db.setJSON('owner/'+id,{state:current.data.state,lock:{token:'fresh',at:Date.now()}},{onlyIfMatch:current.etag});
 const result=await repo.recoverStaleLock({maxAgeMs:300000});
 assert.deepEqual(result,{recovered:false,reason:'LOCK_NOT_STALE'});
});


test('position-only protection can recover a stale idle lease despite unrelated bot intents',async()=>{
 const now=Date.now(),db=database(),repo=liveRepository(db,id),seed=await repo.acquire();
 seed.state.enabled=false;seed.state.protectionOnly=false;
 seed.state.intents=[{id:'old-bot-intent',status:'AWAITING_RECONCILIATION'}];
 await seed.persist(seed.state);await seed.release();
 const current=await db.getWithMetadata('owner/'+id);
 await db.setJSON('owner/'+id,{state:current.data.state,lock:{token:'stale',at:now-360000}},{onlyIfMatch:current.etag});
 const result=await repo.recoverStaleLock({maxAgeMs:300000,now,protectionOnly:true});
 assert.deepEqual(result,{recovered:true,reason:'STALE_IDLE_LOCK_RECOVERED'});
});


test('re-arm recovers a stale stopped protection-only state',async()=>{
 const now=Date.now(),db=database(),repo=liveRepository(db,id),seed=await repo.acquire();
 seed.state.enabled=false;seed.state.protectionOnly=true;
 await seed.persist(seed.state);await seed.release();
 const current=await db.getWithMetadata('owner/'+id);
 await db.setJSON('owner/'+id,{state:current.data.state,lock:{token:'stale',at:now-360000}},{onlyIfMatch:current.etag});
 const result=await repo.recoverStaleLock({maxAgeMs:300000,now,protectionOnly:true});
 assert.deepEqual(result,{recovered:true,reason:'STALE_IDLE_LOCK_RECOVERED'});
});

test('stale enabled lock recovers only after stop fence and complete exchange reconciliation',async()=>{
 const now=Date.now(),db=database(),repo=liveRepository(db,id),seed=await repo.acquire();
 seed.state.enabled=true;seed.state.stopped=false;await seed.persist(seed.state);await seed.release();
 await repo.stop();
 const current=await db.getWithMetadata('owner/'+id);
 await db.setJSON('owner/'+id,{state:current.data.state,lock:{token:'stale-enabled',at:now-360000}},{onlyIfMatch:current.etag});
 const snapshot={complete:true,at:now,balanceCents:1000,orders:[],fills:[],positions:[],settlements:[]};
 const result=await repo.recoverStaleLock({maxAgeMs:300000,now,exchangeSnapshot:snapshot});
 assert.deepEqual(result,{recovered:true,reason:'STALE_IDLE_LOCK_RECOVERED'});
 const recovered=(await repo.read()).state;
 assert.equal(recovered.enabled,false);assert.equal(recovered.stopped,true);
});
test('stale enabled lock recovers after owner manual exit is verified by Kalshi fills',async()=>{
 const {db,repo}=await started(),client=exchange();
 await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});
 await runLiveCycle({repo,client,signals,quoteFor:async()=>quote(49),canTrade:true});
 const before=(await repo.read()).state;
 assert.equal(before.intents.filter(i=>i.action==='buy'&&i.status==='RECONCILED').length,1);
 await client.create({ticker:'BTC-ROUND',client_order_id:'owner-manual-exit',side:'ask',count:'1.00',price:'0.6000',reduce_only:true});
 await repo.stop();
 const now=Date.now(),current=await db.getWithMetadata('owner/'+id);
 await db.setJSON('owner/'+id,{state:current.data.state,lock:{token:'stale-manual-exit',at:now-360000}},{onlyIfMatch:current.etag});
 const snapshot=await client.snapshot();
 const result=await repo.recoverStaleLock({maxAgeMs:300000,now,exchangeSnapshot:snapshot});
 assert.deepEqual(result,{recovered:true,reason:'STALE_IDLE_LOCK_RECOVERED'});
 const recovered=(await repo.read()).state;
 assert.equal(recovered.enabled,false);
 assert.equal(recovered.intents.some(i=>i.manualExit===true&&i.status==='RECONCILED'),true);
 assert.equal(accountRisk(recovered,snapshot,now).open.length,0);
});
test('stale enabled lock never recovers when Kalshi shows an untracked position',async()=>{
 const now=Date.now(),db=database(),repo=liveRepository(db,id),seed=await repo.acquire();
 seed.state.enabled=true;seed.state.stopped=false;await seed.persist(seed.state);await seed.release();
 await repo.stop();
 const current=await db.getWithMetadata('owner/'+id);
 await db.setJSON('owner/'+id,{state:current.data.state,lock:{token:'stale-enabled',at:now-360000}},{onlyIfMatch:current.etag});
 const snapshot={complete:true,at:now,balanceCents:1000,orders:[],fills:[],
  positions:[{ticker:'KXHYPE15M-TEST',position_fp:'1.00'}],settlements:[]};
 const result=await repo.recoverStaleLock({maxAgeMs:300000,now,exchangeSnapshot:snapshot});
 assert.deepEqual(result,{recovered:false,reason:'STALE_LOCK_EXCHANGE_RECONCILIATION_REQUIRED'});
 assert.equal((await repo.read()).lock.token,'stale-enabled');
});
