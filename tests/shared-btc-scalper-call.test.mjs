import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { activeBtcCall, lockBtcCall, parseBtcCallProposal } from '../netlify/functions/lib/btc-scalper-call.mjs';

function blobStore() {
  const records = new Map();
  let version = 0;
  return {
    async getWithMetadata(key) { return records.get(key); },
    async setJSON(key, data, { onlyIfMatch, onlyIfNew }) {
      const row = records.get(key);
      if (onlyIfNew ? !!row : row?.etag !== onlyIfMatch) return { modified: false };
      records.set(key, { data, etag: String(++version) });
      return { modified: true };
    }
  };
}

const source = readFileSync(new URL('../btc-lock-radar.js', import.meta.url), 'utf8');
const client = source.slice(source.indexOf('let sharedBtcReadPending='), source.indexOf('function scalp(market'));
const ticker = 'KXBTC15M-26DEC010000-00';

test('racing entry and exit proposals lock one side and one price across an account', async () => {
  const store = blobStore();
  let now = 10000;
  const submit = (proposal, key = 'account') => lockBtcCall(store, key, proposal, () => now);
  const up = { ticker, expiresAt: now + 60000, side: 'up', entry: 51 };
  const down = { ...up, side: 'down', entry: 59 };
  const [desktop, phone] = await Promise.all([submit(up), submit(down)]);
  assert.deepEqual(phone, desktop);
  assert.equal(phone.side, 'up');
  assert.equal(phone.entry, 51);
  assert.equal((await submit(down, 'other-account')).side, 'down');

  now += 500;
  assert.equal((await submit({ ...up, exitBid: 63 })).exit, null);
  now += 600;
  assert.equal((await submit({ ...down, exitBid: 70 })).exit, null);
  const [firstExit, secondExit] = await Promise.all([submit({ ...up, exitBid: 63 }), submit({ ...up, exitBid: 73 })]);
  assert.deepEqual(firstExit, secondExit);
  assert.equal(secondExit.exit, 'TAKE PROFIT');
  assert.equal(secondExit.exitBid, 63);
  assert.deepEqual(await submit(down), firstExit);

  now = up.expiresAt;
  assert.equal(activeBtcCall(firstExit, now), null);
  const next = { ...down, ticker: 'KXBTC15M-NEXT', expiresAt: now + 900000 };
  assert.equal((await submit(next)).ticker, next.ticker);
  assert.equal((await submit(up)).ticker, next.ticker);
});

test('late joins retain the locked entry and exit and ignore a stale response', async () => {
  const now = Date.now(), positions = new Map(), voice = [];
  const entry = { ticker, entryAt: now - 60000, expiresAt: now + 30000, side: 'up', entry: 51, exit: null };
  const exit = { ...entry, exit: 'TAKE PROFIT', exitAt: now - 30000, exitBid: 63 };
  let response = exit;
  const context = {
    positions, btcEntryMarket: null, reversalReadings: new Map(), selectedCoin: 'BTC',
    document: { hidden: false }, refreshBtcScalpBook() {}, refreshScalpExit() { return true; },
    showingScalpBuyAlert() { return false; }, btcScalpVoiceTarget() { return 61.2; }, AbortSignal,
    fetch: async () => ({ ok: true, json: async () => ({ position: response }) }),
    window: { dispatchEvent: event => voice.push(event.detail) },
    CustomEvent: class { constructor(name, { detail }) { this.detail = detail; } }
  };
  const browser = runInNewContext(client + '\n({ refreshSharedBtcCall, applySharedBtcCall })', context);
  await browser.refreshSharedBtcCall();
  assert.deepEqual(positions.get('BTC'), exit);
  assert.equal(voice.length, 1);
  assert.equal(voice[0].side, 'up');
  assert.equal(voice[0].restored, true);
  browser.applySharedBtcCall(entry);
  assert.deepEqual(positions.get('BTC'), exit);
});

test('invalid BTC proposals cannot create or overwrite a call', () => {
  const now = 50000;
  const call = { ticker, expiresAt: now + 180000, side: 'up', entry: 51 };
  assert.ok(parseBtcCallProposal(call, now));
  for (const invalid of [
    { ticker: 'KXETH15M-26DEC010000-00' }, { expiresAt: now }, { expiresAt: now + 900001 },
    { side: 'mixed' }, { entry: 81 }, { exitBid: 49 }
  ]) assert.equal(parseBtcCallProposal({ ...call, ...invalid }, now), null);
});
