import { getStore } from '@netlify/blobs';
import { getUser } from '@netlify/identity';
import { errorResponse, fail, json } from './lib/access.mjs';
import { activeBtcCall, lockBtcCall, parseBtcCallProposal } from './lib/btc-scalper-call.mjs';

export default async function handler(request) {
  try {
    if (!['GET', 'POST'].includes(request.method)) fail(405, 'Use GET or POST.');
    // The verified session scopes both reads and writes to the same account.
    const user = await getUser();
    if (!user?.id) fail(401, 'Please sign in first.');
    const key = 'current/' + user.id;
    const store = getStore({ name: 'bank-trades-btc-scalper-calls', consistency: 'strong' });
    if (request.method === 'GET') {
      const position = await store.get(key, { type: 'json' });
      return json({ position: activeBtcCall(position, Date.now()) });
    }
    if (request.headers.get('origin') !== new URL(request.url).origin) fail(403, 'Cross-site request blocked.');
    const proposal = parseBtcCallProposal(await request.json().catch(() => null), Date.now());
    if (!proposal) fail(400, 'Invalid BTC Scalper call.');
    return json({ position: await lockBtcCall(store, key, proposal) });
  } catch (error) {
    return errorResponse(error);
  }
}
