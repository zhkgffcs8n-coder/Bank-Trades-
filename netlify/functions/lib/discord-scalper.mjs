const maxCallAge = 15000;
const roundPattern = /^KXBTC15M-[A-Z0-9-]{1,48}$/;

export function discordWebhook(value) {
  try {
    const url = new URL(value);
    if (url.origin !== 'https://discord.com' || url.username || url.password ||
        !/^\/api(?:\/v10)?\/webhooks\/\d+\/[\w-]+$/.test(url.pathname) || url.search || url.hash) return null;
    url.searchParams.set('wait', 'true');
    return url;
  } catch {
    return null;
  }
}

export function parseScalperCall(body, now) {
  const { asset, ticker, side, stage, action, entry, exitBid, at } = body ?? {};
  if (asset !== 'BTC' || typeof ticker !== 'string' || !roundPattern.test(ticker) ||
      !['up', 'down'].includes(side) || !Number.isFinite(entry) || entry <= 0 || entry >= 100 ||
      !Number.isSafeInteger(at) || at > now + 2000 || now - at > maxCallAge) return null;
  const buy = stage === 'entry' && action === 'BUY';
  const exit = stage === 'exit' && ['TAKE PROFIT', 'SELL FAST'].includes(action) &&
    Number.isFinite(exitBid) && exitBid >= 0 && exitBid <= 100;
  return buy || exit ? { ticker, side, stage, action, entry, exitBid, at } : null;
}

export async function deliverScalperCall(store, webhook, call, send = fetch, clock = Date.now) {
  const { ticker, side, stage, action, entry, exitBid, at } = call;
  const key = ticker + '/' + stage;
  const exit = stage === 'exit';
  if (exit) {
    const buy = await store.get(ticker + '/entry', { type: 'json' });
    if (buy?.side !== side || buy?.entry !== entry || buy.at > at) return { status: 'ENTRY_NOT_POSTED' };
    if (buy.state !== 'POSTED') return { status: buy.state === 'SENDING' ? 'PENDING' : 'ENTRY_NOT_POSTED' };
  }

  const prior = await store.getWithMetadata(key, { type: 'json' });
  if (prior && prior.data.state !== 'RATE_LIMITED') return { status: prior.data.state };
  const nextAttemptAt = prior?.data.retryAt ?? 0;
  if (nextAttemptAt > clock()) return { status: 'RATE_LIMITED', retryAfterMs: nextAttemptAt - clock() };
  const receipt = { side, entry, at };
  const claim = await store.setJSON(key, { ...receipt, state: 'SENDING' },
    prior ? { onlyIfMatch: prior.etag } : { onlyIfNew: true });
  if (!claim.modified) return { status: 'PENDING' };

  const label = exit ? action + ' ' + side.toUpperCase() : 'BUY ' + side.toUpperCase();
  const content = [
    (exit ? (action === 'TAKE PROFIT' ? '🎯' : '🚨') : (side === 'up' ? '🟢' : '🔴')) + ' **BTC 15M PRO SCALPER | ' + label + '**',
    '**Entry ask** ' + entry.toFixed(1) + '%' + (exit ? '  ·  **Cash-out bid** ' + exitBid.toFixed(1) + '%' : ''),
    '**Kalshi contract** ' + ticker + '  ·  <t:' + Math.floor(at / 1000) + ':T>',
  ].join('\n');
  let state;
  let retryAfterMs;
  try {
    const response = await send(webhook, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
    });
    if (response.status === 429) {
      const waitSeconds = Number(response.headers.get('retry-after'));
      retryAfterMs = waitSeconds > 0 ? Math.ceil(waitSeconds * 1000) : 1000;
      state = 'RATE_LIMITED';
    } else {
      state = response.ok ? 'POSTED' : 'FAILED';
    }
  } catch {
    // A timeout can occur after Discord accepts a message. Avoid a duplicate post.
    state = 'UNCONFIRMED';
  }

  const updated = await store.setJSON(key, {
    ...receipt, state, ...(retryAfterMs ? { retryAt: clock() + retryAfterMs } : {}),
  }, { onlyIfMatch: claim.etag });
  if (!updated.modified) return { status: 'UNCONFIRMED' };
  return { status: state, ...(retryAfterMs ? { retryAfterMs } : {}) };
}
