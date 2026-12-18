import { liveScalperEvent } from './tradingview-btc.mjs';

// Every authenticated dashboard poll also advances pending, recently accepted
// Pro Scalper events. A first delivery can be recorded while Kalshi is briefly
// unavailable; later polls must retry the execution cycle even after the
// original BUY/exit call is no longer fresh enough to be re-emitted.
export async function deliverOfficialCall(userId, position, { store, traderFactory, now = Date.now } = {}) {
  const signal = liveScalperEvent(position, now());
  const owner = await store.get('runner-owner', { type: 'json' });
  if (!owner?.userId || owner.userId !== userId) return { status: 'RUNNER_OWNER_MISMATCH' };

  const trader = await traderFactory(userId);
  const result = signal ? await trader.accept(signal) : await trader.tick();
  await trader.db.setJSON('official-scalper-delivery/' + userId, {
    at: now(), signalAt: signal?.at ?? null, ticker: signal?.ticker ?? position?.ticker ?? null,
    stage: signal?.stage ?? 'retry', action: signal?.action ?? 'RETRY_PENDING',
    outcome: result.status || 'UNKNOWN', reason: result.reason || null
  });
  return result;
}
