export const feedKey = 'btc/latest';
export const maxAlertAgeMs = 20_000;
export const feedStore = 'bank-trades-tradingview';

export function parseAlert(body, receivedAt) {
  const { symbol, interval, candleCloseAt, direction, bullScore, bearScore } = body ?? {};
  if (symbol !== 'CRYPTO:BTCUSD' || interval !== '1S' ||
      !Number.isSafeInteger(candleCloseAt) || candleCloseAt % 1000 !== 0 ||
      candleCloseAt > receivedAt || receivedAt - candleCloseAt > maxAlertAgeMs ||
      !['UP', 'DOWN', 'MIXED'].includes(direction) ||
      ![bullScore, bearScore].every(score => Number.isInteger(score) && score >= 0 && score <= 13) ||
      (direction === 'UP' && bullScore <= bearScore) ||
      (direction === 'DOWN' && bearScore <= bullScore)) return null;
  return { symbol, interval, candleCloseAt, direction, bullScore, bearScore, receivedAt };
}

export async function recordAlert(store, alert) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const prior = await store.getWithMetadata(feedKey, { type: 'json' });
    if (prior?.data.candleCloseAt >= alert.candleCloseAt) return false;
    const write = await store.setJSON(feedKey, alert,
      prior ? { onlyIfMatch: prior.etag } : { onlyIfNew: true });
    if (write.modified) return true;
  }
  throw new Error('Concurrent alert update');
}

export function assessAlert(alert, roundOpensAt, roundClosesAt, now) {
  if (!alert) return { status: 'UNAVAILABLE' };
  if (!Number.isFinite(roundOpensAt) || !Number.isFinite(roundClosesAt) ||
      alert.candleCloseAt <= roundOpensAt || alert.candleCloseAt >= roundClosesAt || now >= roundClosesAt) {
    return { status: 'ROUND_MISMATCH' };
  }
  const ageMs = now - alert.candleCloseAt;
  if (ageMs < 0 || ageMs > maxAlertAgeMs) return { status: 'STALE', ageMs };
  return { status: 'FRESH', ...alert, ageMs, deliveryMs: alert.receivedAt - alert.candleCloseAt };
}


export function tradingViewEntryCheck(feed, ticker, side, target, now) {
  if (!feed?.enabled) return null;
  if (feed.ticker !== ticker || feed.status !== 'FRESH' ||
      !Number.isFinite(feed.candleCloseAt) || feed.candleCloseAt > now ||
      now - feed.candleCloseAt > maxAlertAgeMs) return 'TradingView BTC 1s alert unavailable or stale';
  if (!Number.isFinite(target) || target <= 0) return 'Kalshi BTC round target unavailable';
  if (feed.direction !== side.toUpperCase()) return 'TradingView BTC 1s direction has not confirmed the entry';
  return null;
}


// Convert the existing server-generated BTC Pro Scalper position into the
// exact event shape consumed by the live execution engine. This is a transport
// adapter only: it does not create or alter strategy decisions.
export function liveScalperEvent(position, now = Date.now()) {
  if (!position || !/^KXBTC15M-[A-Z0-9-]{1,48}$/.test(position.ticker ?? '') ||
      !['up', 'down'].includes(position.side) ||
      !Number.isFinite(position.entry) || position.entry <= 0 || position.entry >= 100) return null;

  if (position.exit) {
    const actions = new Map([
      ['TAKE PROFIT', 'TAKE PROFIT'],
      ['SELL FAST', 'SELL FAST'],
      ['TIME EXIT', 'TIME EXIT'],
      ['EXIT · MOMENTUM REVERSED', 'EXIT']
    ]);
    const action = actions.get(position.exit);
    const at = position.exitAt;
    if (!action || !Number.isFinite(position.exitBid) || position.exitBid <= 0 ||
        position.exitBid > 100 || !Number.isFinite(at) || at > now || now - at > 10_000) return null;
    return { source: 'pro-scalper', ticker: position.ticker, side: position.side,
      stage: 'exit', action, entry: position.entry, exitBid: position.exitBid, at, expiresAt: position.expiresAt ?? at + 900_000 };
  }

  const at = position.entryAt;
  if (!Number.isFinite(at) || at > now || now - at > 10_000) return null;
  return { source: 'pro-scalper', ticker: position.ticker, side: position.side,
    stage: 'entry', action: 'BUY', entry: position.entry, at, expiresAt: position.expiresAt ?? at + 900_000 };
}
