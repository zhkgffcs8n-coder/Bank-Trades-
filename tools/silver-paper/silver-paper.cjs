'use strict';

const SERIES = 'KXSILVER15M';
const FEED = 'Metal.Index.SILVER/USD';
const API = 'https://external-api.kalshi.com/trade-api/v2';
const WS = 'wss://external-api-ws.kalshi.com/trade-api/ws/v2';
const PRICE_SCALE = 10_000;
const ENTRY_START_MS = 60_000;
const ENTRY_STOP_MS = 7_000;
const MAX_TICK_AGE_MS = 2_500;
const MAX_BOOK_REQUEST_MS = 1_500;

function priceTarget(market) {
  const label = /^Target Price:\s*\$([\d,]+(?:\.\d+)?)$/i;
  const match = label.exec(String(market.yes_sub_title || '').trim())
    || label.exec(String(market.subtitle || '').trim());
  const published = match ? Number(match[1].replaceAll(',', '')) : 0;
  const floor = Number(market.floor_strike || 0);
  if (published > 0 && floor > 0 && Math.abs(published - floor) > 0.000001) return NaN;
  return published || floor;
}

function marketRound(market) {
  if (!market?.ticker?.startsWith(SERIES + '-') || market.market_type !== 'binary') return null;
  const closeAt = Date.parse(market.close_time);
  const target = priceTarget(market);
  if (!Number.isFinite(closeAt) || !Number.isFinite(target) || target <= 0) return null;
  if (market.strike_type && !['greater', 'greater_or_equal', 'custom', 'functional'].includes(market.strike_type)) return null;
  return { ticker: market.ticker, closeAt, target };
}

function silverTick(event) {
  const msg = event.msg;
  if (event.type !== 'pyth_value' || msg?.underlying_ticker !== FEED) return null;
  const at = Number(msg.source_ts_ms);
  const price = Number(msg.value_usd);
  return Number.isSafeInteger(at) && at > 0 && Number.isFinite(price) && price > 0
    ? { at, price }
    : null;
}

function bestBid(levels) {
  const level = levels?.at(-1);
  const price = Math.round(Number(level?.[0]) * PRICE_SCALE);
  const depth = Number(level?.[1]);
  if (!(price > 0 && price < PRICE_SCALE && Number.isFinite(depth) && depth >= 1)) return null;
  return { price, depth };
}

function quote(book, side) {
  const bid = bestBid(book?.[side + '_dollars']);
  const opposite = bestBid(book?.[(side === 'yes' ? 'no' : 'yes') + '_dollars']);
  if (!bid || !opposite) return null;
  const ask = PRICE_SCALE - opposite.price;
  if (ask <= bid.price) return null;
  return { ask, bid: bid.price, depth: opposite.depth };
}

function feeUnits(price) {
  // Standard quadratic taker fee, rounded up to a cent, for one contract.
  return 100 * Math.ceil(7 * price * (PRICE_SCALE - price) / (PRICE_SCALE ** 2));
}

function candidate(round, book, ticks, now) {
  const remaining = round.closeAt - now;
  if (remaining > ENTRY_START_MS || remaining < ENTRY_STOP_MS) return null;
  const recent = ticks.filter(tick => tick.at <= now && tick.at >= now - 60_000);
  const latest = recent.at(-1);
  if (!latest || now - latest.at > MAX_TICK_AGE_MS || recent.length < 12) return null;
  if (latest.at - recent[0].at < 40_000) return null;
  for (let i = 1; i < recent.length; i++) {
    if (recent[i].at - recent[i - 1].at > 8_000) return null;
  }

  // Estimate recent squared price movement per second.
  const variance = recent.slice(1).reduce((sum, tick, i) => {
    return sum + (tick.price - recent[i].price) ** 2;
  }, 0) / ((latest.at - recent[0].at) / 1000);
  const distance = latest.price - round.target;
  const band = Math.max(0.005, 2.1 * Math.sqrt(variance * (remaining / 1000 + 2)));
  if (Math.abs(distance) < band) return null;
  const side = distance > 0 ? 'yes' : 'no';
  // Require the side to persist over the last five seconds.
  const confirmation = recent.filter(tick => tick.at >= latest.at - 5_000);
  if (confirmation.length < 3 || confirmation.some(tick => (tick.price - round.target) * Math.sign(distance) <= 0)) {
    return null;
  }

  const offer = quote(book, side);
  if (!offer || offer.depth < 3 || offer.ask - offer.bid > 500) return null;
  // Initial research settings. The entry ceiling is a pricing constraint, not a win forecast.
  if (offer.ask + feeUnits(offer.ask) > 8_500) return null;
  return {
    side, ask: offer.ask, bid: offer.bid, depth: offer.depth,
    silver: latest.price, tickAt: latest.at, band,
  };
}

function paperEntry(previous, next, round, now) {
  if (!previous || !next || previous.side !== next.side || next.ask > previous.ask) return null;
  return {
    ticker: round.ticker, side: next.side, ask: next.ask, fee: feeUnits(next.ask),
    target: round.target, silver: next.silver, tickAt: next.tickAt, at: now, closeAt: round.closeAt,
    signalAt: previous.at, signalAsk: previous.ask, bid: next.bid, depth: next.depth,
  };
}

function settlement(market, trade) {
  if (market?.ticker !== trade.ticker || !['finalized', 'settled'].includes(market.status)) return null;
  if (!['yes', 'no', 'scalar', 'void'].includes(market.result)) return null;
  const value = Number(market.settlement_value_dollars);
  const standardResult = market.result === 'yes' || market.result === 'no';
  if (standardResult) {
    return { result: market.result, payout: trade.side === market.result ? PRICE_SCALE : 0 };
  }
  if (market.settlement_value_dollars == null || market.settlement_value_dollars === ''
      || !Number.isFinite(value) || value < 0 || value > 1) return null;
  return {
    result: market.result,
    payout: Math.round((trade.side === 'yes' ? value : 1 - value) * PRICE_SCALE),
  };
}

function score(trades) {
  let wins = 0;
  let losses = 0;
  let flat = 0;
  let pending = 0;
  let net = 0;
  let peak = 0;
  let drawdown = 0;
  for (const trade of trades) {
    if (trade.payout == null) {
      pending++;
      continue;
    }
    const pnl = trade.payout - trade.ask - trade.fee;
    if (pnl > 0) wins++;
    else if (pnl < 0) losses++;
    else flat++;
    net += pnl;
    peak = Math.max(peak, net);
    drawdown = Math.max(drawdown, peak - net);
  }
  const settled = wins + losses + flat;
  return {
    settled, wins, losses, flat, pending,
    winRatePct: settled ? Math.round(wins / settled * 10_000) / 100 : null,
    netDollars: net / PRICE_SCALE,
    maxDrawdownDollars: drawdown / PRICE_SCALE,
  };
}

function replay(rows) {
  const trades = new Map();
  let previous = null;
  let lastAt = 0;
  for (const row of rows) {
    if (!Number.isSafeInteger(row.at) || row.at <= 0 || row.at < lastAt) {
      throw new Error('Replay requires positive, chronological Unix millisecond timestamps.');
    }
    lastAt = row.at;
    const { market } = row;
    if (row.type === 'reset') {
      previous = null;
      continue;
    }
    if (row.type === 'settlement') {
      const trade = trades.get(market?.ticker);
      const result = trade && settlement(market, trade);
      if (result && row.at >= trade.closeAt && trade.payout == null) Object.assign(trade, result);
      continue;
    }
    if (row.type !== 'snapshot') throw new Error('Unknown replay row type.');
    const round = marketRound(market);
    if (!round || market.status !== 'active' || trades.has(round.ticker)) {
      previous = null;
      continue;
    }
    const next = candidate(round, row.book, row.ticks, row.at);
    if (previous?.ticker === round.ticker && row.at - previous.at >= 1_000 && row.at - previous.at <= 5_000) {
      const trade = paperEntry(previous, next, round, row.at);
      if (trade) trades.set(round.ticker, trade);
    }
    previous = next && { ...next, ticker: round.ticker, at: row.at };
  }
  const entries = [...trades.values()];
  return { ...score(entries), entries };
}

function log(event) {
  console.log(JSON.stringify({ time: new Date().toISOString(), ...event }));
}

async function main(args, env) {
  const { readFileSync, appendFileSync } = await import('node:fs');
  if (args[0] === 'replay' && args.length === 2) {
    const rows = readFileSync(args[1], 'utf8').split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
    log({ type: 'replay', ...replay(rows) });
    return;
  }
  if (!['live', 'score'].includes(args[0]) || args.length > 2) {
    throw new Error('Usage: node silver-paper.cjs live [ledger.sqlite] | score [ledger.sqlite] | replay snapshots.ndjson');
  }

  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(args[1] || 'silver-paper.sqlite');
  db.exec('PRAGMA busy_timeout = 3000');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = FULL');
  db.exec('CREATE TABLE IF NOT EXISTS paper_trades (ticker TEXT PRIMARY KEY, entry_at INTEGER NOT NULL, close_at INTEGER NOT NULL, trade TEXT NOT NULL, result TEXT, payout INTEGER, checked_at INTEGER NOT NULL DEFAULT 0)');
  const entries = db.prepare('SELECT trade, result, payout FROM paper_trades ORDER BY close_at, entry_at, ticker');
  const totals = () => score(entries.all().map(row => ({ ...JSON.parse(row.trade), payout: row.payout })));
  if (args[0] === 'score') {
    log({ type: 'score', ...totals() });
    db.close();
    return;
  }

  const insert = db.prepare('INSERT OR IGNORE INTO paper_trades (ticker, entry_at, close_at, trade) VALUES (?, ?, ?, ?)');
  const hasEntry = db.prepare('SELECT ticker FROM paper_trades WHERE ticker = ?');
  const pending = db.prepare('SELECT ticker, trade FROM paper_trades WHERE payout IS NULL AND close_at <= ? ORDER BY checked_at, close_at LIMIT 8');
  const checked = db.prepare('UPDATE paper_trades SET checked_at = ? WHERE ticker = ?');
  const update = db.prepare('UPDATE paper_trades SET result = ?, payout = ? WHERE ticker = ? AND payout IS NULL');

  const keyId = env.SILVER_KALSHI_KEY_ID;
  if (!keyId || !env.SILVER_KALSHI_KEY_FILE) {
    db.close();
    throw new Error('Set SILVER_KALSHI_KEY_ID and SILVER_KALSHI_KEY_FILE for the silver market-data connection.');
  }
  const optionalCapture = env.SILVER_CAPTURE_PATH;
  const { createPrivateKey, sign, constants } = await import('node:crypto');
  const privateKey = createPrivateKey(readFileSync(env.SILVER_KALSHI_KEY_FILE));
  const { default: WebSocket } = await import('ws');
  const { setTimeout: pause } = await import('node:timers/promises');
  const capture = (row) => {
    if (optionalCapture) appendFileSync(optionalCapture, JSON.stringify(row) + '\n', { mode: 0o600 });
  };

  function auth(path) {
    const timestamp = String(Date.now());
    const signature = sign('sha256', Buffer.from(timestamp + 'GET' + path), {
      key: privateKey,
      padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
    }).toString('base64');
    return {
      'KALSHI-ACCESS-KEY': keyId,
      'KALSHI-ACCESS-TIMESTAMP': timestamp,
      'KALSHI-ACCESS-SIGNATURE': signature,
    };
  }

  async function get(path, timeout = 4_000, signed = false) {
    const url = new URL(API + path);
    const response = await fetch(url, {
      redirect: 'error',
      headers: signed ? auth(url.pathname) : {},
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) throw new Error('Kalshi HTTP ' + response.status + ' for ' + url.pathname);
    return response.json();
  }

  let ticks = [];
  let socket;
  let reconnect;
  let stopping = false;
  let lastTickReceipt = 0;
  let connectedAt = 0;
  function connect() {
    if (stopping) return;
    socket = new WebSocket(WS, {
      headers: auth(new URL(WS).pathname),
      handshakeTimeout: 8_000,
    });
    connectedAt = Date.now();
    socket.on('open', () => socket.send(JSON.stringify({
      id: 1, cmd: 'subscribe', params: { channels: ['pyth_value'], underlying_tickers: [FEED] },
    })));
    socket.on('error', () => log({ type: 'feed_error', reason: 'Kalshi Pyth connection failed.' }));
    socket.on('message', (data) => {
      let event;
      try { event = JSON.parse(data.toString()); }
      catch { return; }
      if (event.type === 'error') {
        log({ type: 'feed_error', reason: 'Kalshi rejected the Pyth feed subscription.', code: event.msg?.code });
        socket.terminate();
        return;
      }
      const tick = silverTick(event);
      const now = Date.now();
      if (!tick || tick.at > now || now - tick.at > MAX_TICK_AGE_MS || tick.at <= (ticks.at(-1)?.at || 0)) return;
      lastTickReceipt = now;
      ticks.push(tick);
      ticks = ticks.filter(point => point.at >= now - 60_000);
    });
    socket.on('close', () => {
      ticks = [];
      lastTickReceipt = 0;
      if (!stopping) reconnect = setTimeout(connect, 15_000);
    });
  }

  const stop = () => {
    stopping = true;
    clearTimeout(reconnect);
    socket?.terminate();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  connect();

  let market;
  let previous;
  let refreshAt = 0;
  let settleAt = 0;
  let statusAt = 0;
  let reason = 'Searching for a silver round';
  log({ type: 'started', series: SERIES, mode: 'paper' });
  try {
    while (!stopping) {
      try {
        let now = Date.now();
        if (socket?.readyState === WebSocket.OPEN && now - Math.max(connectedAt, lastTickReceipt) > 30_000) {
          socket.terminate();
        }
        if (now >= refreshAt) {
          refreshAt = now + 10_000;
          const data = await get('/markets?series_ticker=' + SERIES + '&status=open&limit=100');
          market = (data.markets || []).filter(item => item.status === 'active')
            .map(item => ({ item, round: marketRound(item) }))
            .filter(item => item.round && item.round.closeAt > Date.now())
            .sort((a, b) => a.round.closeAt - b.round.closeAt)[0];
        }

        now = Date.now();
        const remaining = (market?.round.closeAt || 0) - now;
        if (!market || remaining <= 0) reason = 'Waiting for an active silver round';
        else if (hasEntry.get(market.round.ticker)) reason = 'Holding simulated entry until settlement';
        else if (remaining > ENTRY_START_MS || remaining < ENTRY_STOP_MS) reason = 'Outside entry window';
        else {
          const { item, round } = market;
          const bookRequestedAt = Date.now();
          const data = await get('/markets/' + encodeURIComponent(round.ticker) + '/orderbook?depth=1', MAX_BOOK_REQUEST_MS, true);
          now = Date.now();
          const snapshot = { type: 'snapshot', at: now, market: item, book: data.orderbook_fp, ticks };
          const timely = now - bookRequestedAt <= MAX_BOOK_REQUEST_MS;
          const next = timely ? candidate(round, snapshot.book, snapshot.ticks, now) : null;
          // Capture a slow quote as empty so replay also skips it.
          capture(timely ? snapshot : { ...snapshot, book: null });
          if (previous?.ticker === round.ticker && now - previous.at >= 1_000 && now - previous.at <= 5_000) {
            const trade = paperEntry(previous, next, round, now);
            if (trade && insert.run(trade.ticker, trade.at, round.closeAt, JSON.stringify(trade)).changes) {
              log({ type: 'paper_entry', ...trade, entryPct: trade.ask / 100 });
            }
          }
          previous = next && { ...next, ticker: round.ticker, at: now };
          reason = hasEntry.get(round.ticker) ? 'Holding simulated entry until settlement'
            : next ? 'Waiting for a second qualifying quote' : 'Waiting for a fresh feed and qualifying quote';
        }
        if (!market || remaining > ENTRY_START_MS || remaining < ENTRY_STOP_MS) previous = null;
      } catch (error) {
        previous = null;
        market = null;
        refreshAt = Math.min(refreshAt, Date.now() + 3_000);
        capture({ at: Date.now(), type: 'reset' });
        reason = 'Waiting for market data';
        log({ type: 'market_data_error', message: error.message });
      }

      if (Date.now() >= settleAt) {
        settleAt = Date.now() + 20_000;
        await Promise.all(pending.all(Date.now()).map(async ({ ticker, trade }) => {
          checked.run(Date.now(), ticker);
          try {
            const { market: resultMarket } = await get('/markets/' + encodeURIComponent(ticker));
            const result = settlement(resultMarket, JSON.parse(trade));
            if (result) {
              capture({ at: Date.now(), type: 'settlement', market: resultMarket });
              if (update.run(result.result, result.payout, ticker).changes) {
                log({ type: 'paper_settlement', ticker, ...result, ...totals() });
              }
            }
          } catch (error) {
            log({ type: 'settlement_error', ticker, message: error.message });
          }
        }));
      }

      if (Date.now() >= statusAt) {
        statusAt = Date.now() + 15_000;
        log({ type: 'status', ticker: market?.round.ticker, reason, ...totals() });
      }
      if (!stopping) await pause(1_100);
    }
  } finally {
    stop();
    db.close();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

if (require.main === module) {
  main(process.argv.slice(2), process.env).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
