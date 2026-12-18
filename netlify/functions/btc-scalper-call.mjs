import { getUser } from '@netlify/identity';
import { errorResponse, fail, json, member } from './lib/access.mjs';
import { readBtcCall, sampleBtcCall } from './lib/btc-scalper-call.mjs';
import { deliverOfficialCall } from './lib/official-scalper-delivery.mjs';
import { traderStore, createNetlifyTrader } from './lib/netlify-auto-trader.mjs';

const memberChecks = new Map();

async function checkMember(userId) {
  const now = Date.now();
  const cached = memberChecks.get(userId);
  if (cached?.expiresAt > now) return cached.result;
  const result = member().catch(error => {
    if (memberChecks.get(userId)?.result === result) memberChecks.delete(userId);
    throw error;
  });
  if (memberChecks.size >= 256) memberChecks.delete(memberChecks.keys().next().value);
  memberChecks.set(userId, { expiresAt: now + 15000, result });
  return result;
}

export default async function handler(request) {
  try {
    if (!['GET', 'POST'].includes(request.method)) fail(405, 'Use GET or POST.');
    const user = await getUser();
    if (!user?.id) fail(401, 'Please sign in first.');
    if (request.method === 'POST' && request.headers.get('origin') !== new URL(request.url).origin) {
      fail(403, 'Cross-site request blocked.');
    }
    await checkMember(user.id);
    // A browser may request a fresh sample. Its prices and direction never enter the call.
    const position = request.method === 'POST' ? await sampleBtcCall() : await readBtcCall();
    // Deliver the server-authored call directly to live execution. This does
    // not depend on the browser painting BUY/HOLD within a short UI window.
    // acceptScalperEvent is idempotent for duplicate/older event timestamps.
    const delivery = await deliverOfficialCall(user.id, position, {
      store: traderStore(), traderFactory: createNetlifyTrader
    }).catch(error => ({
      status: 'DELIVERY_ERROR', reason: /^[A-Z0-9_]+$/.test(error?.message || '')
        ? error.message : 'OFFICIAL_SCALPER_DELIVERY_FAILED'
    }));
    return json({ position, delivery, serverTime: Date.now() });
  } catch (error) {
    return errorResponse(error);
  }
}
