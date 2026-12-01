import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import test from 'node:test';

const dashboard=readFileSync(new URL('../private/dashboard.html',import.meta.url),'utf8');
const code=dashboard.slice(dashboard.indexOf('const voiceTrackKey='),dashboard.indexOf('const direction='));
const ticker='KXBTC15M-round';
function harness(){
 const listeners=new Map(),messages=[],timers=[],saved=new Map();
 let now=100000;
 const closesAt=now+120000;
 const speech={
  speaking:false,pending:false,
  speak(utterance){this.speaking=true;messages.push(utterance.text)},
  cancels:0,
  cancel(){this.speaking=false;this.cancels++}
 };
 const document={hidden:false,addEventListener:(event,handler)=>listeners.set(event,handler)};
 runInNewContext("let voice=true; const assets=['BTC']; const val=(m,k)=>m[k]/100;\n"+code,{
  document,window:{speechSynthesis:speech,addEventListener:(event,handler)=>listeners.set(event,handler)},
  Date:class extends Date {static now(){return now;}},
  SpeechSynthesisUtterance:class {constructor(text){this.text=text}},
  sessionStorage:{getItem:key=>saved.get(key),setItem:(key,value)=>saved.set(key,value)},
  setInterval:callback=>timers.push(callback)
 });
 const send=(event,detail)=>listeners.get('banktrades:'+event)({detail});
 return {messages,speech,document,listeners,
  advance(ms){now+=ms},
  finish(){speech.speaking=false},
  tick(){timers.forEach(callback=>callback())},
  entry(entry=51){send('scalper-voice',{stage:'entry',asset:'BTC',ticker,side:'up',entry})},
  scalperExit(){send('scalper-voice',{stage:'exit',asset:'BTC',ticker,side:'up',entry:51,action:'TAKE PROFIT',exitBid:69})},
  quote(bid,{round=ticker,age=0,spread=2}={}){
   send('kalshi-quote',{asset:'BTC',available:true,quote_received_at:new Date(now-age).toISOString(),
    market:{ticker:round,close_time:new Date(closesAt).toISOString(),yes_bid:bid,yes_ask:bid+spread,no_bid:100-spread-bid,no_ask:100-bid}});
  },
  candles(green,red,age=0){
   send('btc-voice-candles',{closedAt:now-age,green,red});
  },
  flip(){
   send('shared-signals',[{asset:'BTC',tradingView:{ticker,status:'FRESH',direction:'DOWN',candleCloseAt:now}}]);
  }
 };
}

test('ignores the Pro Scalper exit and cashes out by voice only when its own target is reached',()=>{
 const h=harness();
 h.entry();
 assert.match(h.messages[0],/Buy UP.*target 80 percent bid/);
 h.finish();
 h.quote(69);
 h.scalperExit();
 assert.equal(h.messages.length,2);
 assert.match(h.messages[1],/HOLD UP.*Flip risk score \d+ percent.*Live UP bid 69.0 percent.*Hold target 80 percent/);
 h.advance(1000);
 h.quote(80);
 assert.match(h.messages[2],/Voice tracker.*TAKE PROFIT.*Exit bid 80.0 percent.*Voice target reached/);
 h.advance(1000);
 h.quote(91);
 assert.equal(h.messages.length,3);
});

test('independent voice extends the target to 90 when strong momentum supports it',()=>{
 const h=harness();
 h.entry();
 h.finish();
 h.quote(72);
 h.advance(3000);
 h.quote(79);
 assert.match(h.messages.at(-1),/HOLD UP.*rising 7.0 points.*raising the hold target to 90 percent/);
 h.scalperExit();
 h.advance(1000);
 h.quote(86);
 assert.doesNotMatch(h.messages.at(-1),/TAKE PROFIT/);
 h.advance(1000);
 h.quote(90);
 assert.match(h.messages.at(-1),/TAKE PROFIT.*Exit bid 90.0 percent/);
});

test('a confirmed flip needs two fresh quotes and overrides the hold target',()=>{
 const h=harness();
 h.entry();
 h.finish();
 h.quote(52);
 h.advance(3000);
 h.flip();
 h.quote(48);
 assert.match(h.messages.at(-1),/HIGH FLIP RISK.*Flip risk score 71 percent.*falling 4.0 points/);
 assert.doesNotMatch(h.messages.at(-1),/HOLD|SELL FAST/);
 const count=h.messages.length;
 h.quote(47);
 h.quote(47,{round:'KXBTC15M-other'});
 assert.equal(h.messages.length,count);
 h.advance(1000);
 h.quote(47);
 assert.match(h.messages.at(-1),/SELL FAST.*Exit bid 47.0 percent.*Flip confirmed.*Flip risk score \d+ percent.*DOWN watch ask 53.0 percent.*lost aux privileges/);
});

test('stale quotes are excluded and the voice tracker does not announce an expired bid',()=>{
 const h=harness();
 h.quote(60);
 h.entry();
 h.finish();
 h.advance(6000);
 h.quote(91,{age:5500});
 h.tick();
 assert.match(h.messages.at(-1),/Quote stale.*Flip risk and momentum unavailable/);
 h.advance(114000);
 h.tick();
 assert.match(h.messages.at(-1),/ROUND CLOSED.*No fresh bid available/);
});

test('protects a strong move after a sustained pullback without using the Scalper exit',()=>{
 const h=harness();
 h.entry();
 h.finish();
 h.quote(72);
 h.advance(3000);
 h.quote(79);
 h.advance(1000);
 h.quote(86);
 h.scalperExit();
 h.advance(1000);
 h.quote(79);
 assert.doesNotMatch(h.messages.at(-1),/TAKE PROFIT/);
 h.advance(1000);
 h.quote(78);
 assert.match(h.messages.at(-1),/TAKE PROFIT.*Exit bid 78.0 percent.*pulled back 8.0 points/);
});

test('calls a protective exit before the flip is confirmed and before the bid hits 2 percent',()=>{
 const h=harness();
 h.entry();
 h.quote(64);
 h.advance(1000);
 h.quote(54);
 assert.equal(h.speech.cancels,1);
 assert.match(h.messages.at(-1),/SELL FAST.*Exit bid 54.0 percent.*High flip risk.*Flip risk score 65 percent.*falling 10.0 points/);
 const count=h.messages.length;
 h.advance(1000);
 h.quote(2);
 assert.equal(h.messages.length,count);
});

test('gives an urgent exit at the observable bid after a gap straight to 2 percent',()=>{
 const h=harness();
 h.entry();
 h.quote(2);
 assert.match(h.messages.at(-1),/SELL FAST.*Exit bid 2.0 percent.*High flip risk.*Flip risk score 97 percent/);
});

test('a sharp drop on an unusually wide book gives a risk warning without a protective exit',()=>{
 const h=harness();
 h.entry();
 h.finish();
 h.quote(64);
 h.advance(1000);
 h.quote(50,{spread:10});
 assert.match(h.messages.at(-1),/HIGH FLIP RISK.*Flip risk score 65 percent/);
 assert.doesNotMatch(h.messages.at(-1),/SELL FAST|TAKE PROFIT/);
});

test('recaps a hold every twelve seconds and explains supporting and opposing closed candles',()=>{
 const h=harness();
 h.entry();
 h.finish();
 h.candles(3,0);
 h.quote(67);
 assert.match(h.messages.at(-1),/live bid still supports holding.*3 of the last 3 closed one-minute Bitcoin candles were green. That supports UP/);
 const count=h.messages.length;
 h.finish();
 h.candles(0,3);
 h.advance(11999);
 h.quote(67);
 assert.equal(h.messages.length,count);
 h.advance(1);
 h.quote(67);
 assert.match(h.messages.at(-1),/Hold with caution.*3 of the last 3 closed one-minute Bitcoin candles were red. That works against UP/);
});

test('keeps giving market updates after a voice exit until the round closes',()=>{
 const h=harness();
 h.entry();
 h.finish();
 h.quote(80);
 assert.match(h.messages.at(-1),/TAKE PROFIT/);
 const count=h.messages.length;
 h.finish();
 h.advance(11000);
 h.quote(74);
 assert.equal(h.messages.length,count);
 h.advance(1000);
 h.candles(1,2);
 h.quote(68);
 assert.match(h.messages.at(-1),/After the exit alert.*Live UP bid 68.0 percent.*2 of the last 3 closed one-minute Bitcoin candles were red/);
 assert.doesNotMatch(h.messages.at(-1),/HOLD|TAKE PROFIT|SELL FAST/);
 h.finish();
 h.advance(108000);
 h.tick();
 assert.equal(h.messages.length,count+1);
});

test('stale candle data is reported as unavailable',()=>{
 const h=harness();
 h.entry();
 h.finish();
 h.candles(3,0,91000);
 h.quote(66);
 assert.match(h.messages.at(-1),/Fresh Bitcoin candle evidence unavailable/);
 assert.doesNotMatch(h.messages.at(-1),/candles were green/);
});
