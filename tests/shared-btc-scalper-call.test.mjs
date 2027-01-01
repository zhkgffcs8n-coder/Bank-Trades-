import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { advanceBtcCall, readBtcCall } from '../netlify/functions/lib/btc-scalper-call.mjs';

function blobStore() {
  const records = new Map();
  let version = 0;
  return {
    async get(key) { return records.get(key)?.data; },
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
const clockSource = source.slice(source.indexOf('let btcServerClockOffset;'), source.indexOf('function showingScalpEntry('));
const ticker = 'KXBTC15M-26DEC010000-00';

function snapshot(now, { side = 'UP', yes = 50, no = 49, market } = {}) {
  market ??= {
    ticker,
    open_time: new Date(100000).toISOString(),
    close_time: new Date(1000000).toISOString(),
    floor_strike: 95000
  };
  return {
    market, depth: { ticker: market.ticker, at: now, yes: { price: yes / 100 }, no: { price: no / 100 } },
    alert: { direction: side, candleCloseAt: now - 1000, receivedAt: now - 900 }, useTradingView: true
  };
}

test('all sessions read one locked side, entry, and exit per round', async () => {
  const store = blobStore();
  let now = 200000;
  const clock = () => now;
  const up = snapshot(now);
  const down = snapshot(now, { side: 'DOWN', yes: 41, no: 58 });
  const [desktop, phone] = await Promise.all([advanceBtcCall(store, up, clock), advanceBtcCall(store, down, clock)]);
  assert.deepEqual(phone, desktop);
  assert.equal(phone.side, 'up');
  assert.equal(phone.entry, 51);

  now += 500;
  assert.equal((await advanceBtcCall(store, snapshot(now, { yes: 63, no: 36 }), clock)).exit, null);
  now += 600;
  const [exit, duplicateExit] = await Promise.all([
    advanceBtcCall(store, snapshot(now, { yes: 63, no: 36 }), clock),
    advanceBtcCall(store, snapshot(now, { yes: 73, no: 26 }), clock)
  ]);
  assert.deepEqual(exit, duplicateExit);
  assert.equal(exit.exit, 'TAKE PROFIT');
  assert.equal(exit.exitBid, 63);
  assert.deepEqual(await readBtcCall(store, clock), exit);
  assert.deepEqual(await advanceBtcCall(store, down, clock), exit);

  now = exit.expiresAt;
  assert.equal(await readBtcCall(store, clock), null);
  now += 60000;
  const market = { ...up.market, ticker: 'KXBTC15M-NEXT', open_time: new Date(exit.expiresAt).toISOString(),
    close_time: new Date(exit.expiresAt + 900000).toISOString() };
  assert.equal((await advanceBtcCall(store, snapshot(now, { market }), clock)).ticker, market.ticker);
  assert.equal((await advanceBtcCall(store, up, clock)).ticker, market.ticker);
});

test('only fresh same-round depth and direction qualify a TradingView entry', async () => {
  const now = 200000, clock = () => now, store = blobStore();
  const good = snapshot(now);
  assert.equal(await advanceBtcCall(store, { ...good, depth: { ...good.depth, at: now - 1001 } }, clock), null);
  assert.equal(await advanceBtcCall(store, { ...good, depth: { ...good.depth, ticker: 'KXBTC15M-OTHER' } }, clock), null);
  assert.equal(await advanceBtcCall(store, { ...good, alert: { ...good.alert, candleCloseAt: 100000 } }, clock), null);
  assert.equal(await advanceBtcCall(store, snapshot(now, { yes: 81, no: 18 }), clock), null);
  assert.equal((await advanceBtcCall(store, snapshot(now, { yes: 61, no: 38 }), clock)).entry, 62);
});

test('late joins retain the locked entry and exit and ignore a stale response', async () => {
  const now = Date.now(), positions = new Map(), voice = [];
  const entry = { ticker, entryAt: now - 60000, expiresAt: now + 30000, side: 'up', entry: 51, exit: null };
  const exit = { ...entry, exit: 'TAKE PROFIT', exitAt: now - 30000, exitBid: 63 };
  let response = exit, requestOptions;
  const context = {
    positions, btcEntryMarket: {ticker: 'KXBTC15M-STALE'}, reversalReadings: new Map(), selectedCoin: 'BTC',
    Date: class extends Date { static now() { return now + 400000; } },
    performance: { now: () => 1000 },
    document: { hidden: false }, persistScalpPosition() {}, refreshBtcScalpBook() {}, refreshScalpExit() { return true; },
    showingScalpBuyAlert() { return false; }, btcScalpVoiceTarget() { return 61.2; }, AbortSignal,
    fetch: async (_url, options) => { requestOptions=options; return { ok: true, json: async () => ({ position: response, serverTime: now, delivery: {status:'RECORDED'} }) }; },
    window: { dispatchEvent: event => voice.push(event.detail) },
    CustomEvent: class { constructor(name, { detail }) { this.detail = detail; } }
  };
  const browser = runInNewContext(clockSource + client + '\n({ refreshSharedBtcCall, applySharedBtcCall })', context);
  await browser.refreshSharedBtcCall();
  assert.deepEqual(positions.get('BTC'), exit);
  assert.equal(voice.length, 1);
  assert.equal(requestOptions.method, 'POST');
  assert.equal(voice[0].side, 'up');
  assert.equal(voice[0].restored, true);
  browser.applySharedBtcCall(entry);
  assert.deepEqual(positions.get('BTC'), exit);
});

test('BTC position is restored only from the server-authoritative call, never stale browser storage', () => {
  const restoreStart=source.indexOf('function restoreScalpPositions(');
  const restoreEnd=source.indexOf('const positions=restoreScalpPositions',restoreStart);
  const restoreSource=source.slice(restoreStart,restoreEnd);
  const now=Date.now();
  const saved={coin:'BTC',expiresAt:now+120000,position:{ticker:'KXBTC15M-26DEC170230-00',side:'up',entry:42,entryAt:now-30000,exit:null}};
  const storage={getItem:key=>key==='btOfficialScalpCallsV1'?JSON.stringify([saved]):null};
  const restored=runInNewContext(restoreSource+';restoreScalpPositions', {Date,Map})(storage,now);
  assert.equal(restored.get('BTC').side,'up');
  assert.match(source,/const positions=restoreScalpPositions\(localStorage\);positions\.delete\('BTC'\)/);
  assert.match(source,/void refreshSharedBtcCall\(\)/);
});

test('BTC calls are excluded from browser storage and restored from the server', () => {
  const restoreStart=source.indexOf('function restoreScalpPositions(');
  const restoreEnd=source.indexOf('const positions=restoreScalpPositions',restoreStart);
  const restoreSource=source.slice(restoreStart,restoreEnd);
  assert.match(restoreSource,/restored\.set\(row\.coin,position\)/);
  assert.doesNotMatch(restoreSource,/row\.coin!=='BTC'/);
  assert.match(source,/void refreshSharedBtcCall\(\)/);
  assert.match(source,/const positions=restoreScalpPositions\(localStorage\);positions\.delete\('BTC'\)/);
});


test('BTC UI cannot create a competing browser-local direction', () => {
  const start=source.indexOf('function scalp(market');
  const end=source.indexOf('function showScalp(',start);
  const body=source.slice(start,end);
  assert.match(body,/if\(selectedCoin==='BTC'\)[\s\S]*?Official Pro Scalper is evaluating this round[\s\S]*?Following the official Pro Scalper call[\s\S]*?return;/);
  assert.match(body,/Never create a browser-local BTC entry or exit/);
});


test('a delayed BTC server response displays BUY before its already-recorded exit', () => {
  const start=source.indexOf('const scalpEntryVisibleUntil=');
  const end=source.indexOf('function btcScalpVoiceTarget',start);
  const visibility=source.slice(start,end);
  let now=500000;
  const context={
    Date:class extends Date { static now(){return now;} },
    performance:{now:()=>now}
  };
  const api=runInNewContext(visibility+'\\n({scalpEntryVisibleUntil,showingScalpBuyAlert,visibleScalpExit})',context);
  const position={ticker:'KXBTC15M-TEST',side:'down',entry:62,entryAt:now-120000,
    exit:'TAKE PROFIT',exitBid:77,exitAt:now-110000};
  api.scalpEntryVisibleUntil.set(position,now+3000);
  assert.equal(api.showingScalpBuyAlert(position),true);
  assert.equal(api.visibleScalpExit(position),null);
  now+=3001;
  assert.equal(api.showingScalpBuyAlert(position),false);
  assert.equal(api.visibleScalpExit(position),'TAKE PROFIT');

  const btcStart=source.indexOf('function scalp(market');
  const btcEnd=source.indexOf('// Each coin quote is delivered immediately',btcStart);
  const btcBranch=source.slice(btcStart,btcEnd);
  assert.match(btcBranch,/const visibleExit=visibleScalpExit\\(official\\)/);
  assert.match(btcBranch,/showingScalpBuyAlert\\(official\\)\\?scalpEntryAction\\(official\\)/);
  assert.match(source,/scalpEntryVisibleUntil\\.set\\(position,now\\+3000\\)/);
});
