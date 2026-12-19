import { getUser } from '@netlify/identity';
import { getStore } from '@netlify/blobs';
import { errorResponse, fail, json, member } from './lib/access.mjs';
import { feedHistoryKey, feedKey, feedStore, readAlertHistory } from './lib/tradingview-btc.mjs';
import { readBtcCall } from './lib/btc-scalper-call.mjs';

export default async function handler(request) {
  try {
    if (request.method !== 'GET') fail(405, 'GET only.');
    const user = await getUser();
    if (!user?.id) fail(401, 'Please sign in first.');
    await member();
    const url = new URL(request.url);
    const rawSince = Number(url.searchParams.get('since') || 0);
    const since = Number.isSafeInteger(rawSince) && rawSince >= 0 ? rawSince : 0;
    const rawLimit = Number(url.searchParams.get('limit') || 300);
    const limit = Number.isSafeInteger(rawLimit) ? Math.max(1, Math.min(300, rawLimit)) : 300;
    const store = getStore({ name: feedStore, consistency: 'strong' });
    const [latest, candles, position] = await Promise.all([
      store.get(feedKey, { type: 'json' }).catch(() => null),
      readAlertHistory(store, since, limit),
      readBtcCall().catch(() => null)
    ]);
    return json({
      source: 'TradingView CRYPTO:BTCUSD 1S webhook',
      latest,
      candles,
      position,
      serverTime: Date.now()
    });
  } catch (error) {
    return errorResponse(error);
  }
}
