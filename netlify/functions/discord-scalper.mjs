import { getStore } from '@netlify/blobs';
import { errorResponse, fail, json, owner } from './lib/access.mjs';
import { deliverScalperCall, discordWebhook, parseScalperCall } from './lib/discord-scalper.mjs';

export default async function handler(request) {
  try {
    if (request.method !== 'POST') fail(405, 'POST only.');
    if (request.headers.get('origin') !== new URL(request.url).origin) fail(403, 'Origin mismatch.');
    const webhook = discordWebhook(process.env.DISCORD_VIP_SCALPER_WEBHOOK_URL);
    if (!webhook) fail(503, 'Discord Scalper alerts are unavailable.');
    await owner();
    const call = parseScalperCall(await request.json().catch(() => null), Date.now());
    if (!call) fail(400, 'Invalid or stale BTC Pro Scalper call.');
    const store = getStore({ name: 'bank-trades-discord-scalper', consistency: 'strong' });
    const result = await deliverScalperCall(store, webhook, call);
    if (result.status === 'FAILED' || result.status === 'UNCONFIRMED') {
      console.warn('VIP Discord Scalper delivery', { ticker: call.ticker, stage: call.stage, status: result.status });
    }
    return json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
