import { getStore } from '@netlify/blobs';
import { championSpotEvidence } from '../../../src/champion-live-shadow.mjs';
import { replayChampionScalper } from '../../../src/champion-scalper-replay.mjs';
import { parseDepthV8 } from '../../../src/scalper-v8.mjs';
import legacy from './legacy/data.cjs';
import { assessAlert, feedKey, feedStore } from './tradingview-btc.mjs';

const callKey = 'shared/current';
const options = { consistency: 'strong' };
const roundTicker = /^KXBTC15M-[A-Z0-9-]{1,48}$/;
const callStore = () => getStore({ name: 'bank-trades-btc-scalper-calls', ...options });

function activeRecord(record, now) {
  return record?.position?.expiresAt > now ? record : null;
}

async function readRecord(store, clock) {
  const record = await store.get(callKey, { type: 'json' });
  return activeRecord(record, clock());
}

export async function readBtcCall(store = callStore(), clock = Date.now) {
  return (await readRecord(store, clock))?.position ?? null;
}

function directionFromSpot(spot, now) {
  if (!spot || !(now - spot.at >= 0 && now - spot.at <= 90000) ||
      !(now - spot.candleAt <= 180000 && spot.candleAt <= spot.at)) return 'mixed';
  const diff = spot.bull - spot.bear;
  const side = diff >= 4 ? 'up' : diff <= -4 ? 'down' : 'mixed';
  return spot.direction === side ? side : 'mixed';
}

function reversalFor(position, quotes, evidence, previous) {
  if (!evidence) return { reading: previous, confirmed: false };
  const opposite = position.side === 'up' ? 'down' : 'up';
  if (evidence.side !== opposite || quotes[opposite].bid < 50 ||
      quotes[opposite].ask <= quotes[position.side].ask) return { reading: null, confirmed: false };
  const sameSource = previous?.source === evidence.source;
  if (sameSource && evidence.at <= previous.at) return { reading: previous, confirmed: false };
  const age = sameSource ? evidence.at - previous.at : Infinity;
  const maxAge = evidence.source === 'tradingview' ? 20000 : 180000;
  const count = age >= 1000 && age <= maxAge ? previous.count + 1 : 1;
  return { reading: { source: evidence.source, at: evidence.at, count }, confirmed: count >= 2 };
}

function evaluateCall(record, { market, depth, alert, spot, useTradingView }, now) {
  const ticker = market?.ticker;
  const opensAt = Date.parse(market?.open_time);
  const expiresAt = Date.parse(market?.close_time);
  const secondsLeft = (expiresAt - now) / 1000;
  const current = record?.position;
  if (!roundTicker.test(ticker ?? '') || !(opensAt <= now && secondsLeft > 0 && secondsLeft <= 900) ||
      depth?.ticker !== ticker || (current && current.ticker !== ticker) ||
      !(now - depth.at >= 0 && now - depth.at <= (current ? 1800 : 1000)) ||
      depth.at <= (record?.observedAt ?? -Infinity) || current?.exit) return null;
  const upBid = Math.round(depth.yes.price * 10000) / 100;
  const downBid = Math.round(depth.no.price * 10000) / 100;
  if (![upBid, downBid].every(bid => bid > 0 && bid < 100) || Math.round((upBid + downBid) * 100) > 10000) return null;
  const quotes = {
    up: { ask: (10000 - Math.round(downBid * 100)) / 100, bid: upBid },
    down: { ask: (10000 - Math.round(upBid * 100)) / 100, bid: downBid }
  };
  const feed = assessAlert(alert, opensAt, expiresAt, now);
  const tradingViewSide = feed.status === 'FRESH' && ['UP', 'DOWN'].includes(feed.direction)
    ? feed.direction.toLowerCase() : 'mixed';
  const spotSide = directionFromSpot(spot, now);
  if (!current) {
    const side = useTradingView ? tradingViewSide : spotSide;
    if (side === 'mixed') return null;
    const { bid, ask } = quotes[side];
    // Match the original Pro Scalper round coverage: allow fresh, same-round
    // TradingView direction throughout the round, but never open in the final 3m.
    const windowOpen = secondsLeft >= 180 && (!useTradingView || Number(market.floor_strike) > 0);
    if (!windowOpen || ask < 35 || ask > 80 || Math.round((ask - bid) * 100) > 300) return null;
    return {
      position: { ticker, expiresAt, side, entry: ask, entryAt: now, exit: null },
      market: { ticker, open_time: market.open_time, close_time: market.close_time },
      observedAt: depth.at
    };
  }
  if (current.expiresAt !== expiresAt || now - current.entryAt < 1000) return null;
  const evidence = tradingViewSide !== 'mixed'
    ? { side: tradingViewSide, source: 'tradingview', at: feed.candleCloseAt }
    : spotSide !== 'mixed'
      ? { side: spotSide, source: 'spot', at: spot.candleAt }
      : null;
  const { reading, confirmed } = reversalFor(current, quotes, evidence, record.reversal);
  const { position } = replayChampionScalper({
    ticker, secondsLeft, quotes, reversalConfirmed: confirmed, exitPolicy: 'confirmed-reversal'
  }, current);
  if (!position.exit && reading === record.reversal) return null;
  return { ...record, position: position.exit ? { ...position, exitAt: now } : current, reversal: reading, observedAt: depth.at };
}

export async function advanceBtcCall(store, snapshot, clock = Date.now) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const row = await store.getWithMetadata(callKey, { type: 'json' });
    const now = clock();
    const record = activeRecord(row?.data, now);
    const update = evaluateCall(record, snapshot, now);
    if (!update) return record?.position ?? null;
    const result = await store.setJSON(callKey, update, row ? { onlyIfMatch: row.etag } : { onlyIfNew: true });
    if (result.modified) return update.position;
  }
  return readBtcCall(store, clock);
}

async function marketData(params) {
  const result = await legacy.handler({ httpMethod: 'GET', queryStringParameters: params });
  return result.statusCode === 200 ? JSON.parse(result.body) : null;
}

let spotSample, spotRead;
function readSpot() {
  if (spotSample && Date.now() - spotSample.at < 30000) return spotSample.evidence;
  spotRead ??= marketData({ mode: 'btc-candles' }).then(data => {
    spotSample = { at: Date.now(), evidence: championSpotEvidence(data) };
    return spotSample.evidence;
  }).finally(() => { spotRead = undefined; });
  return spotRead;
}

let samplePending;
export function sampleBtcCall(alert) {
  // Coalesce browser hints within an instance. Webhook alerts carry a new candle.
  if (alert) return sampleLatestCall(alert);
  samplePending ??= sampleLatestCall().finally(() => { samplePending = undefined; });
  return samplePending;
}

async function sampleLatestCall(alert) {
  const store = callStore();
  const record = await readRecord(store, Date.now);
  const current = record?.position ?? null;
  if (current?.exit) return current;
  const useTradingView = process.env.TRADINGVIEW_BTC_ENTRIES === 'true';
  const [market, candle] = await Promise.all([
    record?.market ?? marketData({ mode: 'markets', asset: 'BTC', live: '1' })
      .then(listing => listing?.results?.[0]?.market),
    process.env.TRADINGVIEW_BTC_WEBHOOK_KEY
      ? getStore({ name: feedStore, ...options }).get(feedKey, { type: 'json' }).catch(() => alert)
      : null
  ]);
  if (!roundTicker.test(market?.ticker ?? '')) return current;
  const now = Date.now();
  const open = Date.parse(market.open_time), close = Date.parse(market.close_time);
  const feed = assessAlert(candle, open, close, now);
  const freshDirection = feed.status === 'FRESH' && ['UP', 'DOWN'].includes(feed.direction);
  if (!current && useTradingView && (!freshDirection || close - now > 840000 || close - now < 420000)) return null;
  const spot = (!current && !useTradingView) || (current && !freshDirection) ? await readSpot() : null;
  const requestedAt = Date.now();
  const result = await marketData({ mode: 'orderbook', live: '1', ticker: market.ticker });
  const orderbook = result?.orderbook;
  const depth = parseDepthV8(orderbook?.orderbook_fp ? orderbook : { orderbook_fp: orderbook }, market.ticker, requestedAt);
  if (!depth) return current;
  return advanceBtcCall(store, { market, depth, alert: candle, spot, useTradingView });
}
