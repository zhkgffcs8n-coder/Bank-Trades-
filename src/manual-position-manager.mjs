// Separate, read-only decision layer for manually entered Kalshi positions.
// This module does not alter or import Pro Scalper / Cross-Coin Caller logic and
// never submits, cancels, or modifies exchange orders.

const finite = Number.isFinite;
const clamp01 = value => finite(value) && value >= 0 && value <= 1;

function validatePolicy(policy) {
  if (!policy || !clamp01(policy.takeProfitReturnPct) || policy.takeProfitReturnPct <= 0 ||
      !clamp01(policy.stopLossReturnPct) || policy.stopLossReturnPct <= 0 ||
      !clamp01(policy.trailingGivebackReturnPct) || policy.trailingGivebackReturnPct <= 0 ||
      !clamp01(policy.trailActivationReturnPct) ||
      !Number.isSafeInteger(policy.emergencyExitSeconds) ||
      policy.emergencyExitSeconds < 0 || policy.emergencyExitSeconds > 900) {
    throw new TypeError('A complete, valid position-risk policy is required');
  }
}

function validatePosition(position) {
  if (!position || !['UP', 'DOWN'].includes(position.side) ||
      !finite(position.averageFillPrice) || position.averageFillPrice <= 0 ||
      position.averageFillPrice >= 1 ||
      !finite(position.filledQuantity) || position.filledQuantity <= 0 ||
      !finite(position.entryFees) || position.entryFees < 0 ||
      !finite(position.peakNetReturnPct) || position.peakNetReturnPct < 0) {
    throw new TypeError('Position must use confirmed fills, quantity, fees, and peak return');
  }
}

export function evaluateManualPosition({ position, quote, now = Date.now(), policy }) {
  validatePolicy(policy);
  validatePosition(position);

  if (!quote || !finite(quote.bid) || quote.bid <= 0 || quote.bid >= 1 ||
      !finite(quote.receivedAt) || !finite(now) || quote.receivedAt > now ||
      !finite(quote.bidSize) || quote.bidSize < 0) {
    return { action: 'WAIT FOR FRESH QUOTE', reason: 'MISSING_OR_INVALID_EXECUTABLE_BID' };
  }

  const maxQuoteAgeMs = Number.isSafeInteger(policy.maxQuoteAgeMs) ? policy.maxQuoteAgeMs : 1500;
  if (now - quote.receivedAt > maxQuoteAgeMs) {
    return { action: 'WAIT FOR FRESH QUOTE', reason: 'STALE_QUOTE', quoteAgeMs: now - quote.receivedAt };
  }

  const entryNotional = position.averageFillPrice * position.filledQuantity;
  const totalEntryCost = entryNotional + position.entryFees;
  if (!(totalEntryCost > 0)) throw new TypeError('Position entry cost must be positive');

  // Exit fees are an estimate until an exchange sell fill is reconciled.
  const estimatedExitFees = finite(quote.estimatedExitFees) && quote.estimatedExitFees >= 0
    ? quote.estimatedExitFees : 0;
  const grossPnl = (quote.bid - position.averageFillPrice) * position.filledQuantity;
  const estimatedNetPnl = grossPnl - position.entryFees - estimatedExitFees;
  const netReturnPct = estimatedNetPnl / totalEntryCost;
  const peakNetReturnPct = Math.max(position.peakNetReturnPct, netReturnPct);
  const executableQuantity = Math.min(position.filledQuantity, quote.bidSize);
  const common = {
    side: position.side,
    entryPrice: position.averageFillPrice,
    currentBid: quote.bid,
    filledQuantity: position.filledQuantity,
    executableQuantity,
    grossPnl,
    entryFees: position.entryFees,
    estimatedExitFees,
    estimatedNetPnl,
    netReturnPct,
    peakNetReturnPct,
    quoteAgeMs: now - quote.receivedAt,
    pnlStatus: 'ESTIMATED_UNREALIZED_UNTIL_SELL_FILL_CONFIRMED'
  };

  let action = 'HOLD';
  let reason = 'POSITION_WITHIN_CONFIGURED_RISK_BAND';
  if (netReturnPct <= -policy.stopLossReturnPct) {
    action = 'SELL FAST';
    reason = 'STOP_LOSS_THRESHOLD_REACHED';
  } else if (netReturnPct >= policy.takeProfitReturnPct) {
    action = 'TAKE PROFIT';
    reason = 'TAKE_PROFIT_TARGET_REACHED';
  } else if (peakNetReturnPct >= policy.trailActivationReturnPct &&
             peakNetReturnPct - netReturnPct >= policy.trailingGivebackReturnPct) {
    action = 'TAKE PROFIT';
    reason = 'TRAILING_PROFIT_GUARD';
  } else if (finite(position.secondsToExpiry) &&
             position.secondsToExpiry <= policy.emergencyExitSeconds) {
    action = 'SELL FAST';
    reason = 'EXPIRY_RISK_EXIT';
  }

  if (action !== 'HOLD' && executableQuantity <= 0) {
    return { ...common, action: 'EXIT BLOCKED', reason: 'NO_EXECUTABLE_BID_SIZE', requestedAction: action };
  }

  return { ...common, action, reason };
}
