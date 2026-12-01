import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import test from 'node:test';

const dashboard=readFileSync(new URL('../private/dashboard.html',import.meta.url),'utf8');
const code=dashboard.slice(dashboard.indexOf('const holdRiskLines='),dashboard.indexOf('const direction='));
function harness(){
 const listeners=new Map(),messages=[];
 let now=100000;
 const speech={
  speaking:false,pending:false,
  speak(utterance){this.speaking=true;messages.push(utterance)},
  cancel(){this.speaking=false}
 };
 const document={hidden:false,addEventListener:(event,handler)=>listeners.set(event,handler)};
 runInNewContext("let voice=true; const assets=['BTC'];\n"+code,{
  document,window:{speechSynthesis:speech,addEventListener:(event,handler)=>listeners.set(event,handler)},
  Date:class extends Date {static now(){return now;}},
  SpeechSynthesisUtterance:class {constructor(text){this.text=text}}
 });
 return {messages,speech,document,listeners,
  advance(ms){now+=ms},
  finish(){speech.speaking=false;messages.at(-1)?.onend?.()},
  send(fields){listeners.get('banktrades:scalper-voice')({detail:{
   stage:'hold',asset:'BTC',side:'down',ticker:'round',entry:51,bid:56,secondsLeft:120,risk:'aligned',...fields
  }})}
 };
}

test('steady holds speak the live bid and countdown at 30-second intervals',()=>{
 const h=harness();
 h.send();
 assert.match(h.messages[0].text,/Hold DOWN.*supports the hold.*Live bid 56.0 percent. 5.0 points above entry. 120 seconds left. Diamond hands/);
 h.finish();
 h.advance(29999);
 h.send({bid:50});
 assert.equal(h.messages.length,1);
 h.advance(1);
 h.send({bid:50,secondsLeft:90});
 assert.match(h.messages[1].text,/1.0 point below entry. 90 seconds left/);
});

test('a flip warning and official exit can interrupt a spoken hold',()=>{
 const h=harness();
 h.send();
 h.send({risk:'elevated'});
 assert.match(h.messages[1].text,/Elevated flip risk/);
 h.send({stage:'exit',action:'SELL FAST',exitBid:44});
 assert.match(h.messages[2].text,/SELL FAST.*Exit bid 44.0 percent.*lost aux privileges/);
 assert.equal(h.messages.length,3);
});

test('unavailable and expired quotes cannot speak a live price',()=>{
 const h=harness();
 h.send({secondsLeft:0});
 h.send({risk:'stale'});
 assert.equal(h.messages.length,1);
 assert.match(h.messages[0].text,/Live bid unavailable. Flip risk unavailable/);
 assert.doesNotMatch(h.messages[0].text,/56.0 percent/);
 h.document.hidden=true;
 h.listeners.get('visibilitychange')();
 assert.equal(h.speech.speaking,false);
 h.send();
 assert.equal(h.messages.length,1);
});

test('confirmed flips distinguish the original hold from the hypothetical opposite setup',()=>{
 const h=harness();
 const flip={side:'up',ask:64,target:76.8};
 h.send({risk:'confirmed',target:61.2,flip});
 assert.match(h.messages[0].text,/Hold DOWN. Flip confirmed. Pro Scalper is still calling hold./);
 assert.match(h.messages[0].text,/Cash-out target 61.2 percent bid, if reached. UP watch ask 64.0 percent. No new buy call. From that ask, cash-out target 76.8 percent bid, if reached./);
 h.send({stage:'exit',action:'SELL FAST',exitBid:44,confirmedFlip:true,flip});
 assert.match(h.messages[1].text,/SELL FAST.*Exit bid 44.0 percent. Flip confirmed. UP watch ask 64.0 percent. No new buy call./);
});
