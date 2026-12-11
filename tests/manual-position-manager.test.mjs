import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateManualPosition } from '../src/manual-position-manager.mjs';
import { evaluateManualPositionGuidance } from '../src/manual-position-protection.mjs';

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

const protectionLimits={profitPct:15,stopPct:8,trailPct:4,trailActivationPct:5};
const accountPosition={ticker:'KXBTC15M-TEST',side:'up',entryCents:40};
test('holds a profitable pullback when a fresh high-confidence Pro Scalper signal confirms the held side',()=>{
 const result=evaluateManualPositionGuidance({position:accountPosition,bidCents:43,peakCents:48,limits:protectionLimits,
  signals:[{ticker:accountPosition.ticker,stage:'entry',action:'BUY UP',score:82,at:10000}],now:10500});
 assert.equal(result.action,'HOLD UP');assert.equal(result.evidence,'FRESH_PRO_SCALPER_CONFIRMATION');
});
test('hard stop loss still exits even when Pro Scalper supports holding',()=>{
 const result=evaluateManualPositionGuidance({position:accountPosition,bidCents:36,peakCents:40,limits:protectionLimits,
  signals:[{ticker:accountPosition.ticker,stage:'entry',action:'BUY UP',score:95,at:10000}],now:10500});
 assert.equal(result.action,'SELL UP');assert.equal(result.reason,'STOP_LOSS');
});
test('take-profit target always cashes out instead of waiting for another signal',()=>{
 const result=evaluateManualPositionGuidance({position:accountPosition,bidCents:47,peakCents:47,limits:protectionLimits,signals:[],now:10500});
 assert.equal(result.action,'SELL UP');assert.equal(result.reason,'TAKE_PROFIT');
});
test('fresh high-confidence opposite-side signal requests an exit',()=>{
 const result=evaluateManualPositionGuidance({position:accountPosition,bidCents:42,peakCents:42,limits:protectionLimits,
  signals:[{ticker:accountPosition.ticker,stage:'entry',action:'BUY DOWN',score:88,at:10000}],now:10500});
 assert.equal(result.action,'SELL UP');assert.equal(result.evidence,'FRESH_OPPOSITE_SIGNAL');
});
