// Public Coinbase spot evidence. Contract prices and exit tracking come from Kalshi.
export const SPOT_ASSETS = new Set(['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'ZEC']);
const MAX_WINDOW = 900;
const FRESH_TRADE_MS = 10_000;

export function createSpotTape() {
  let then = null, sequence = null;
  const tapes = new Map(), ids = new Map();
  function reset() {
    then = sequence = null;
    tapes.clear();
    ids.clear();
  }
  function push(message, now) {
    if (!Number.isInteger(message?.sequence_num)) return false;
    if (sequence !== null && message.sequence_num !== sequence + 1) reset();
    sequence = message.sequence_num;
    then ??= now;
    const cutoff = Math.floor(now / 1000) - MAX_WINDOW;
    for (const [id, time] of ids) {
      if (now - time <= FRESH_TRADE_MS) break;
      ids.delete(id);
    }
    const changed = new Set();
    for (const event of message.events ?? []) {
      if (event.type !== 'update') continue;
      for (const trade of event.trades ?? []) {
        const asset = /^([A-Z]+)-USD$/.exec(trade.product_id)?.[1];
        const at = Date.parse(trade.time), value = Number(trade.price) * Number(trade.size);
        if (!SPOT_ASSETS.has(asset) || !trade.trade_id || !['BUY', 'SELL'].includes(trade.side) ||
            !(at >= now - FRESH_TRADE_MS && at <= now + 1000 && Number.isFinite(value) && value > 0)) continue;
        const id = asset + ':' + trade.trade_id;
        if (ids.has(id)) continue;
        ids.set(id, now);
        if (!tapes.has(asset)) tapes.set(asset, {buckets:new Map(), last:at});
        const {buckets} = tapes.get(asset);
        const key = Math.floor(at / 1000);
        if (!buckets.has(key)) buckets.set(key, {net:0, total:0, trades:0, whaleNet:0});
        const bucket = buckets.get(key), signed = trade.side === 'SELL' ? value : -value;
        bucket.net += signed;
        bucket.total += value;
        bucket.trades++;
        if (value >= 250_000) bucket.whaleNet += signed;
        const tape = tapes.get(asset);
        tape.last = Math.max(tape.last, at);
        changed.add(asset);
      }
    }
    for (const asset of changed) {
      const {buckets} = tapes.get(asset);
      for (const second of buckets.keys()) if (second < cutoff) buckets.delete(second);
    }
    return changed.size > 0;
  }
  function summarize(asset, now) {
    const tape = tapes.get(asset);
    if (!tape || then === null || now - tape.last > FRESH_TRADE_MS) return {};
    const end = Math.floor(now / 1000);
    const result = {};
    for (const duration of [30, 300, MAX_WINDOW]) {
      if (now - then < duration * 1000) continue;
      let net = 0, total = 0, trades = 0, whaleNet = 0;
      for (const [second, bucket] of tape.buckets) {
        if (second < end - duration || second > end) continue;
        net += bucket.net;
        total += bucket.total;
        trades += bucket.trades;
        whaleNet += bucket.whaleNet;
      }
      if (trades >= 10 && total > 0) result[duration] = {delta:net / total * 100, whaleNet};
    }
    return result;
  }
  return {push, summarize, reset};
}

export function spotBookPressure(book) {
  if (!Array.isArray(book?.bids) || !Array.isArray(book?.asks)) return null;
  const levels = rows => rows.slice(0, 20).map(([price, size]) => ({price:Number(price), size:Number(size)}))
    .filter(({price, size}) => price > 0 && size > 0 && Number.isFinite(price * size));
  const bids = levels(book.bids), asks = levels(book.asks);
  if (!bids.length || !asks.length || bids[0].price >= asks[0].price) return null;
  const notional = levels => levels.reduce((sum, row) => sum + row.price * row.size, 0);
  const buy = notional(bids), sell = notional(asks);
  return (buy - sell) / (buy + sell) * 100;
}

export function liveStructureTurn(samples, now) {
  const recent = (samples ?? []).filter(tick => tick.t >= now - 12_000 && tick.t <= now);
  const latest = recent.at(-1);
  if (recent.length < 5 || now - latest.t > 2000 || latest.t - recent[0].t < 4000) return null;
  const earlier = recent.slice(0, -1);
  const low = Math.min(...earlier.map(tick => tick.price));
  const high = Math.max(...earlier.map(tick => tick.price));
  const nearby = earlier.slice(-2).map(tick => tick.price);
  const minimumMove = Math.max(latest.price * 0.0002, (high - low) * 0.2);
  if (latest.price > Math.max(...nearby) && latest.price - low >= minimumMove) return 'UP';
  if (latest.price < Math.min(...nearby) && high - latest.price >= minimumMove) return 'DOWN';
  return null;
}

const STRUCTURE_SETUP_MS = 4 * 60_000;

export function observeStructureSetup(previous, ticker, frames, at) {
  const trend = frames?.find(frame => frame.minutes === 5)?.structure;
  const fast = frames?.find(frame => frame.minutes === 1)?.structure;
  if (!trend || !Number.isFinite(at)) return null;
  const sameRound = previous?.ticker === ticker;
  if (sameRound && at <= previous.at) return previous;
  const strongSide = trend.trend === 'UP' || trend.trend === 'DOWN' ? trend.trend : null;
  const active = sameRound && at - previous.leadAt <= STRUCTURE_SETUP_MS &&
    (!strongSide || strongSide === previous.side);
  if (active) {
    const pullingBack = fast?.zone === 'discount' || trend.zone === 'discount';
    return {...previous, at, pullbackAt:previous.pullbackAt ?? (pullingBack ? at : null)};
  }
  if (strongSide && trend.zone === 'premium') return {ticker, side:strongSide, leadAt:at, pullbackAt:null, at};
  return null;
}

export function analysisEntry(quote, frames, context) {
  const {short, five, fifteen, book} = context ?? {};
  if (!Number.isFinite(book)) return null;
  const flow = Number.isFinite(five) ? five : short;
  const fast = frames?.find(frame => frame.minutes === 1)?.structure?.trend;
  const medium = frames?.find(frame => frame.minutes === 5)?.structure?.trend;
  const higher = frames?.find(frame => frame.minutes === 15)?.structure?.trend;
  if (!fast || !medium || !higher || !Number.isFinite(flow)) return null;
  const sign = Math.sign(flow);
  const side = sign > 0 ? 'UP' : 'DOWN';
  const opposite = sign > 0 ? 'DOWN' : 'UP';
  const {ask, bid, askSize, hasAskLiquidity} = quote[side];
  const longerAgrees = Number.isFinite(fifteen) && sign * fifteen >= 8;
  const againstStructure = fast === opposite && higher === opposite;
  const earlySurge = !Number.isFinite(fifteen) && (fast === side || medium === side) &&
    Math.abs(flow) >= (Number.isFinite(five) ? 16 : 20);
  if (!(Math.abs(flow) >= 12 && sign * book >= 10 && (longerAgrees || earlySurge) &&
      (!againstStructure || longerAgrees) && medium !== opposite &&
      ask >= 1 && ask <= 85 && bid > 0 && ask - bid <= Math.min(4, ask / 2) &&
      (hasAskLiquidity || askSize > 0))) return null;
  const source = context.source === 'perpetual' ? 'BTC perpetual flow and book pressure' : 'Spot flow and book pressure';
  const reason = againstStructure
    ? source + ' favor ' + side + ' while the spot trend points the other way.'
    : source + ' agree with the spot setup.';
  return ['BUY ' + side, reason, side, bid < 56];
}
