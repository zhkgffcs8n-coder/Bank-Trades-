import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { deliverScalperCall, discordWebhook, parseScalperCall } from '../netlify/functions/lib/discord-scalper.mjs';

const at = 1800000000000;
const buy = { asset: 'BTC', ticker: 'KXBTC15M-ROUND', stage: 'entry', action: 'BUY', side: 'down', entry: 45, at };
const exit = { ...buy, stage: 'exit', action: 'TAKE PROFIT', exitBid: 62, at: at + 1000 };
const webhook = discordWebhook('https://discord.com/api/webhooks/123/test-token');

function receiptStore() {
  const records = new Map();
  let version = 0;
  return {
    async get(key) { return records.get(key)?.data; },
    async getWithMetadata(key) { return records.get(key); },
    async setJSON(key, data, { onlyIfNew, onlyIfMatch }) {
      if (onlyIfNew && records.has(key) || onlyIfMatch && records.get(key)?.etag !== onlyIfMatch) {
        return { modified: false };
      }
      const etag = String(++version);
      records.set(key, { data, etag });
      return { modified: true, etag };
    },
  };
}

test('only fresh actionable BTC events and a Discord webhook are accepted', () => {
  assert.equal(webhook.searchParams.get('wait'), 'true');
  assert.equal(discordWebhook('https://discord.com.example.com/api/webhooks/123/token'), null);
  assert.equal(parseScalperCall(buy, at).entry, 45);
  assert.equal(parseScalperCall(exit, at + 1000).exitBid, 62);
  for (const invalid of [{ ...buy, asset: 'ETH' }, { ...buy, action: 'HOLD' }, { ...buy, at: at - 16000 }]) {
    assert.equal(parseScalperCall(invalid, at), null);
  }
});

test('only one BUY is posted across concurrent calls and its matching cash-out follows', async () => {
  const store = receiptStore();
  const payloads = [];
  const send = async (url, options) => {
    assert.equal(url, webhook);
    payloads.push(JSON.parse(options.body));
    return new Response('{}');
  };
  assert.equal((await deliverScalperCall(store, webhook, exit, send)).status, 'ENTRY_NOT_POSTED');
  await Promise.all([deliverScalperCall(store, webhook, buy, send), deliverScalperCall(store, webhook, buy, send)]);
  assert.equal((await deliverScalperCall(store, webhook, { ...exit, side: 'up' }, send)).status, 'ENTRY_NOT_POSTED');
  assert.equal((await deliverScalperCall(store, webhook, exit, send)).status, 'POSTED');
  await deliverScalperCall(store, webhook, exit, send);
  assert.equal(payloads.length, 2);
  assert.match(payloads[0].content, /BUY DOWN.*\n.*45\.0%/);
  assert.match(payloads[1].content, /TAKE PROFIT DOWN.*\n.*62\.0%/);
  assert.deepEqual(payloads[0].allowed_mentions, { parse: [] });
});

test('Discord rate limits can be retried while ambiguous sends are deduplicated', async () => {
  const store = receiptStore();
  let now = at;
  let attempts = 0;
  const send = async () => {
    if (++attempts === 1) return new Response(null, { status: 429, headers: { 'retry-after': '1.5' } });
    throw Error('Connection closed');
  };
  const deliver = () => deliverScalperCall(store, webhook, buy, send, () => now);
  assert.deepEqual(await deliver(), { status: 'RATE_LIMITED', retryAfterMs: 1500 });
  assert.equal((await deliver()).status, 'RATE_LIMITED');
  now += 1500;
  assert.equal((await deliver()).status, 'UNCONFIRMED');
  assert.equal((await deliver()).status, 'UNCONFIRMED');
  assert.equal(attempts, 2);
});

test('the dashboard relays the official voice event even if the exit arrives during entry delivery', async () => {
  let listen;
  let releaseEntry;
  const posted = [];
  const script = readFileSync(new URL('../discord-scalper.js', import.meta.url), 'utf8');
  runInNewContext(script, {
    Date, AbortSignal, setTimeout,
    window: { addEventListener(event, handler) {
      assert.equal(event, 'banktrades:scalper-voice');
      listen = handler;
    } },
    async fetch(url, { body }) {
      assert.equal(url, '/.netlify/functions/discord-scalper');
      const { stage } = JSON.parse(body);
      posted.push(stage);
      if (stage === 'entry') await new Promise(resolve => { releaseEntry = resolve; });
      return Response.json({ status: 'POSTED' });
    },
  });
  listen({ detail: { ...buy, asset: 'ETH' } });
  listen({ detail: buy });
  listen({ detail: exit });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(posted, ['entry']);
  releaseEntry();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(posted, ['entry', 'exit']);
});
