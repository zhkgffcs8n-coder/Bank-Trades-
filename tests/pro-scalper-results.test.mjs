import assert from 'node:assert/strict';
import test from 'node:test';
import {validProScalperCall,settleProScalperCall} from '../src/pro-scalper-results.mjs';

const now=Date.now();
const call={asset:'BTC',ticker:'KXBTC15M-TEST',side:'up',entry:48,at:now-900000,expiresAt:now-1000,result:'PENDING'};
test('only supported 15-minute crypto calls are accepted',()=>{
 assert.equal(validProScalperCall(call,now),true);
 assert.equal(validProScalperCall({...call,ticker:'KXGOLD15M-TEST'},now),false);
 assert.equal(validProScalperCall({...call,asset:'GOLD'},now),false);
});
test('official yes/no settlement becomes an immutable green/red result',()=>{
 assert.equal(settleProScalperCall(call,'yes',now).result,'WIN');
 assert.equal(settleProScalperCall(call,'no',now).result,'LOSS');
 assert.equal(settleProScalperCall({...call,side:'down'},'no',now).result,'WIN');
});
test('pending call cannot settle before its round expires or from an unknown outcome',()=>{
 assert.equal(settleProScalperCall({...call,expiresAt:now+1000},'yes',now),null);
 assert.equal(settleProScalperCall(call,'unknown',now),null);
});

test('older saved calls can still settle after a delayed scheduler restart',()=>{
 const delayed={...call,at:now-3*86400000,expiresAt:now-3*86400000+900000};
 assert.equal(settleProScalperCall(delayed,'yes',now).result,'WIN');
});
