import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateManualPosition } from '../src/manual-position-manager.mjs';
import { verifyManualProtectionPending } from '../src/manual-position-protection.mjs';

const policy = {
  takeProfitReturnPct: 0.15,
  stopLossReturnPct: 0.12,
  trailActivationReturnPct: 0.10,
  trailingGivebackReturnPct: 0.06,
  emergencyExitSeconds: 8,
  maxQuoteAgeMs: 1500
};
const position = overrides => ({
  side: 'UP',
  averageFillPrice: 0.40,
  filledQuantity: 10,
  entryFees: 0.10,
  peakNetReturnPct: 0,
  ...overrides
});
const quote = overrides => ({
  bid: 0.42,
  bidSize: 10,
  receivedAt: 1000,
  estimatedExitFees: 0.05,
  ...overrides
});

test('holds when the position remains inside configured risk bands', () => {
  const result = evaluateManualPosition({ position: position(), quote: quote(), now: 1100, policy });
  assert.equal(result.action, 'HOLD');
  assert.equal(result.pnlStatus, 'ESTIMATED_UNREALIZED_UNTIL_SELL_FILL_CONFIRMED');
});

test('waits rather than making an exit decision from a stale quote', () => {
  const result = evaluateManualPosition({ position: position(), quote: quote(), now: 3000, policy });
  assert.equal(result.action, 'WAIT FOR FRESH QUOTE');
  assert.equal(result.reason, 'STALE_QUOTE');
});

test('takes profit when the net return reaches the configured target', () => {
  const result = evaluateManualPosition({
    position: position(),
    quote: quote({ bid: 0.49 }),
    now: 1100,
    policy
  });
  assert.equal(result.action, 'TAKE PROFIT');
  assert.equal(result.reason, 'TAKE_PROFIT_TARGET_REACHED');
});

test('sells fast when the net loss reaches the configured stop', () => {
  const result = evaluateManualPosition({
    position: position(),
    quote: quote({ bid: 0.34 }),
    now: 1100,
    policy
  });
  assert.equal(result.action, 'SELL FAST');
  assert.equal(result.reason, 'STOP_LOSS_THRESHOLD_REACHED');
});

test('protects a previously achieved profit using the trailing guard', () => {
  const result = evaluateManualPosition({
    position: position({ peakNetReturnPct: 0.18 }),
    quote: quote({ bid: 0.44 }),
    now: 1100,
    policy
  });
  assert.equal(result.action, 'TAKE PROFIT');
  assert.equal(result.reason, 'TRAILING_PROFIT_GUARD');
});

test('blocks an exit when no executable bid size is available', () => {
  const result = evaluateManualPosition({
    position: position(),
    quote: quote({ bid: 0.49, bidSize: 0 }),
    now: 1100,
    policy
  });
  assert.equal(result.action, 'EXIT BLOCKED');
  assert.equal(result.requestedAction, 'TAKE PROFIT');
});

test('rejects missing risk policy instead of inventing trading thresholds', () => {
  assert.throws(() => evaluateManualPosition({
    position: position(), quote: quote(), now: 1100, policy: {}
  }), /risk policy/);
});

test('waits when the exit-fee estimate is unavailable', () => {
  const result = evaluateManualPosition({
    position: position(),
    quote: quote({ estimatedExitFees: undefined }),
    now: 1100,
    policy
  });
  assert.equal(result.action, 'WAIT FOR FRESH QUOTE');
  assert.equal(result.reason, 'MISSING_OR_INVALID_EXECUTABLE_BID');
});

const exitSnapshot = ({side='up',direction=true,action='executed'}={}) => {
  const now=Date.now();
  const order={order_id:'exit-1',client_order_id:'client-1',ticker:'KXBTC15M-TEST',status:action,fill_count_fp:'2.00'};
  const fill={order_id:'exit-1',ticker:'KXBTC15M-TEST',count_fp:'2.00',yes_price_dollars:'0.60',no_price_dollars:'0.40',fee_cost:'0.01',action:'sell',side:side==='up'?'yes':'no'};
  if(direction){
    fill.outcome_side=side==='up'?'no':'yes';
    fill.book_side=side==='up'?'ask':'bid';
  }
  return {complete:true,at:now,orders:[order],fills:[fill]};
};
const pendingExit = side => ({ticker:'KXBTC15M-TEST',clientOrderId:'client-1',orderId:'exit-1',side,qty:2,entryCents:50});

test('reconciles Kalshi UP closing fills represented by outcome/book direction',()=>{
  const result=verifyManualProtectionPending(pendingExit('up'),exitSnapshot({side:'up'}));
  assert.equal(result.status,'EXIT_ORDER_RECONCILED');
  assert.equal(result.filled,2);
  assert.equal(result.remaining,0);
});

test('reconciles Kalshi DOWN closing fills represented by outcome/book direction',()=>{
  const result=verifyManualProtectionPending(pendingExit('down'),exitSnapshot({side:'down'}));
  assert.equal(result.status,'EXIT_ORDER_RECONCILED');
  assert.equal(result.filled,2);
});

test('continues to reconcile legacy sell fills',()=>{
  const result=verifyManualProtectionPending(pendingExit('up'),exitSnapshot({side:'up',direction:false}));
  assert.equal(result.status,'EXIT_ORDER_RECONCILED');
});

test('uses modern outcome_side and book_side when reconciling current Kalshi fills',()=>{
  const snapshot=exitSnapshot({side:'up'});
  delete snapshot.fills[0].action;
  delete snapshot.fills[0].side;
  snapshot.fills[0].outcome_side='no';
  snapshot.fills[0].book_side='ask';
  const result=verifyManualProtectionPending(pendingExit('up'),snapshot);
  assert.equal(result.status,'EXIT_ORDER_RECONCILED');
  assert.equal(result.filled,2);
});

test('reconciles a modern DOWN exit as YES exposure on the bid book',()=>{
  const snapshot=exitSnapshot({side:'down'});
  delete snapshot.fills[0].action;
  delete snapshot.fills[0].side;
  snapshot.fills[0].outcome_side='yes';
  snapshot.fills[0].book_side='bid';
  const result=verifyManualProtectionPending(pendingExit('down'),snapshot);
  assert.equal(result.status,'EXIT_ORDER_RECONCILED');
  assert.equal(result.filled,2);
});

test('rejects a modern Kalshi bid fill as an exit',()=>{
  const snapshot=exitSnapshot({side:'up'});
  delete snapshot.fills[0].action;
  delete snapshot.fills[0].side;
  snapshot.fills[0].outcome_side='no';
  snapshot.fills[0].book_side='bid';
  const result=verifyManualProtectionPending(pendingExit('up'),snapshot);
  assert.equal(result.status,'EXIT_FILL_DIRECTION_MISMATCH');
});

test('rejects a fill whose sold side does not close the pending position',()=>{
  const snapshot=exitSnapshot({side:'up'});
  snapshot.fills[0].side='no';
  snapshot.fills[0].outcome_side='yes';
  const result=verifyManualProtectionPending(pendingExit('up'),snapshot);
  assert.equal(result.status,'EXIT_FILL_DIRECTION_MISMATCH');
});
