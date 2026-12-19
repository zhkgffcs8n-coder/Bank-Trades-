import { timingSafeEqual } from 'node:crypto';
import { getStore } from '@netlify/blobs';
import { claimStrategySample, feedStore, parseAlert, recordAlert } from './lib/tradingview-btc.mjs';
import { sampleBtcCall } from './lib/btc-scalper-call.mjs';
import { deliverOfficialCall } from './lib/official-scalper-delivery.mjs';
import { traderStore, createNetlifyTrader } from './lib/netlify-auto-trader.mjs';

async function sampleAndDeliverLiveSignal(alert) {
  const position = await sampleBtcCall(alert);
  // Live delivery is opt-in and reuses the existing BTC Pro Scalper decision.
  // No browser session is needed; the authenticated owner is registered by START.
  if (process.env.TRADINGVIEW_BTC_ENTRIES !== 'true') return;
  const store = traderStore();
  const owner = await store.get('runner-owner', { type: 'json' });
  if (!owner?.userId) return;
  // Fresh alerts retry any already-recorded Pro Scalper event while Kalshi
  // recovers, even after the original signal timestamp is no longer re-emitted.
  await deliverOfficialCall(owner.userId, position, {
    store, traderFactory: createNetlifyTrader
  });
}

export default async function handler(request, context) {
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  const receivedAt = Date.now();
  const secret = process.env.TRADINGVIEW_BTC_WEBHOOK_KEY;
  if (!secret || !/^[a-f0-9]{64}$/.test(secret)) return new Response(null, { status: 503 });
  const supplied = new URL(request.url).searchParams.get('key') ?? '';
  if (!/^[a-f0-9]{64}$/.test(supplied) ||
      !timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(secret, 'hex'))) {
    return new Response(null, { status: 401 });
  }

  let body;
  try {
    const reader = request.body?.getReader();
    if (!reader) return new Response(null, { status: 400 });
    const chunks = [];
    let byteCount = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteCount += value.length;
      if (byteCount > 2048) {
        await reader.cancel();
        return new Response(null, { status: 413 });
      }
      chunks.push(Buffer.from(value));
    }
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return new Response(null, { status: 400 });
  }
  const alert = parseAlert(body, receivedAt);
  if (!alert) return new Response(null, { status: 422 });

  try {
    const store = getStore({ name: feedStore, consistency: 'strong' });
    const recorded = await recordAlert(store, alert);
    const shouldSample = recorded && await claimStrategySample(store, alert.candleCloseAt).catch(() => true);
    if (shouldSample) {
      const sample = sampleAndDeliverLiveSignal(alert).catch(error => {
        console.error('BTC Pro Scalper server delivery failed', error.name);
      });
      if (context?.waitUntil) context.waitUntil(sample);
      else await sample;
    }
    return new Response(null, { status: recorded ? 201 : 204 });
  } catch {
    return new Response(null, { status: 503 });
  }
}
