const ASSETS = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'HYPE', 'ZEC'];
const SPOT_ASSETS = new Set(['BTC', 'ETH', 'SOL', 'XRP', 'DOGE']);
const MAX_QUOTE_AGE = 5000;
const FLIP_START = 56;
const FLIP_CONFIRM = 65;
const FLIP_HOLD = 60_000;
const ENTRY_DISPLAY_MS = 12_000;
const opposite = side => side === 'UP' ? 'DOWN' : 'UP';

function price(market, field) {
  const dollars = market[field + '_dollars'];
  const value = dollars ?? market[field];
  return value == null || value === '' ? NaN : Math.round(Number(value) * (dollars == null ? 100 : 10_000)) / 100;
}

export function readFlipQuote(row, now) {
  const {asset, market, available} = row ?? {};
  const at = Date.parse(row?.quote_received_at);
  const close = Date.parse(market?.close_time);
  if (!available || !ASSETS.includes(asset) || !market?.ticker?.startsWith('KX' + asset + '15M-') ||
      !Number.isFinite(at) || at > now + 2000 || now - at > MAX_QUOTE_AGE || !(close > now && close <= now + 900_000)) return null;
  const size = (field, complement) => Number(market[field + '_size_fp'] ?? market[complement + '_size_fp']) || 0;
  const UP = {bid: price(market, 'yes_bid'), ask: price(market, 'yes_ask'), askSize: size('yes_ask', 'no_bid')};
  const DOWN = {bid: price(market, 'no_bid'), ask: price(market, 'no_ask'), askSize: size('no_ask', 'yes_bid')};
  if (![UP, DOWN].every(({bid, ask}) => bid >= 0 && bid <= ask && ask <= 100) ||
      UP.bid + DOWN.bid > 100 || UP.ask + DOWN.ask < 100) return null;
  return {ticker: market.ticker, close, at, UP, DOWN, strike: Number(market.floor_strike) || null};
}

export function observeFlip(previous, quote) {
  const side = quote.UP.bid >= FLIP_START ? 'UP' : quote.DOWN.bid >= FLIP_START ? 'DOWN' : null;
  const sameRound = previous?.ticker === quote.ticker;
  const continuous = sameRound && quote.at - previous.at <= MAX_QUOTE_AGE;
  const confirmed = sameRound ? previous.confirmed : null;
  const strongSince = side && quote[side].bid >= FLIP_CONFIRM
    ? (continuous && previous.candidate === side ? previous.strongSince : null) ?? quote.at
    : null;
  const held = strongSince === null ? 0 : quote.at - strongSince;
  const nextConfirmed = held >= FLIP_HOLD ? side : confirmed;
  const flipped = Boolean(confirmed && nextConfirmed !== confirmed);
  return {
    ticker: quote.ticker, at: quote.at, candidate: side, strongSince, held, confirmed: nextConfirmed,
    flippedAt: flipped ? quote.at : sameRound ? previous.flippedAt : null,
  };
}

const proceeds = (position, bid) => (bid - position.entry) * position.count / 100 - position.fees;
const trailed = (position, peak) => peak >= position.follow ||
  (position.lockProfit != null && proceeds(position, peak) >= position.lockProfit);

export function reviewPosition(position, quote, flip) {
  if (quote.ticker !== position.ticker) return {action: 'ROUND CLOSED', reason: 'Check Kalshi for the fill or settlement.'};
  if (position.exit) return position.exit;
  const bid = quote[position.side].bid;
  const otherSide = opposite(position.side);
  const opposingBid = quote[otherSide].bid;
  if (bid <= 0) return {action: 'NO CASH-OUT BID', reason: 'Kalshi has no positive bid for this side.'};
  const peak = position.peak ?? position.entry;
  // A cheap reversal starts with the other side favored. Only fresh pressure after a recovery is a reversal.
  const opposingPressure = !position.early || peak >= FLIP_START || flip.flippedAt > position.at;
  if (opposingPressure && flip.confirmed === otherSide && flip.held >= FLIP_HOLD && opposingBid >= FLIP_CONFIRM) {
    return {action: 'EXIT', reason: otherSide + ' held a 65%+ bid for a full minute.'};
  }
  if (position.stop !== null && bid <= position.stop) return {action: 'EXIT', reason: 'Bid hit your safety stop.'};
  if (position.target !== null && bid >= position.target) return {action: 'TAKE PROFIT', reason: 'Bid reached your cash-out target.'};
  if (trailed(position, peak) && peak - bid >= position.trail) {
    return {action: proceeds(position, bid) > 0 ? 'TAKE PROFIT' : 'EXIT', reason: 'Bid fell ' + (peak - bid).toFixed(1) + ' points from its peak.'};
  }
  if (opposingPressure && opposingBid >= FLIP_START) return {action: 'EXIT WATCH', reason: otherSide + ' is gaining. Flip confirmation is still pending.'};
  return {action: 'HOLD', reason: trailed(position, peak) ? 'Profit trail is active.' : 'Watching the bid and opposite-side pressure.'};
}

export function entryCall(quote, flip, frames, flow, remaining, now) {
  if (remaining <= 30_000) return ['FINAL 30S WATCH', 'Kalshi settles on a benchmark average. A last-second spot cross can differ from settlement.'];
  if (remaining <= 60_000) return ['SETTLEMENT WATCH', 'The final benchmark averaging window is underway.'];
  const side = flip.candidate;
  if (flip.confirmed && side && side !== flip.confirmed) {
    const progress = flip.strongSince === null ? 'Needs a 65% bid' : Math.floor(flip.held / 1000) + '/60 seconds above the threshold';
    return ['FLIP STARTING · ' + side, progress + '.'];
  }
  if (flip.flippedAt && now - flip.flippedAt <= 60_000 && side === flip.confirmed && quote[side].bid >= FLIP_CONFIRM) {
    const {ask, bid} = quote[side];
    if (ask < 95 && ask - bid <= 4) return ['BUY ' + side, side + ' held a 65%+ bid for a full minute.', side];
    return ['FLIP CONFIRMED · ' + side, 'Waiting for a tighter spread and an ask below 95%.'];
  }
  const frame = frames?.find(f => f.minutes === 5)?.structure;
  const fastTrend = frames?.find(f => f.minutes === 1)?.structure?.trend;
  const setup = frame?.trend === 'UP' && frame.zone === 'discount' ? 'UP' :
    frame?.trend === 'DOWN' && frame.zone === 'premium' ? 'DOWN' : null;
  if (setup) {
    const {bid, ask, askSize} = quote[setup];
    const label = setup === 'UP' ? '5m uptrend in discount' : '5m downtrend in premium';
    if (side === setup && bid > 0 && ask - bid <= 4 && ask < 95) return ['BUY ' + setup, label + ' with Kalshi bid support.', setup];
    const slowTrend = frames?.find(f => f.minutes === 15)?.structure?.trend;
    if (fastTrend === setup && slowTrend === setup && (setup === 'UP' ? flow >= 20 : flow <= -20) &&
        bid > 0 && askSize > 0 && ask <= 40 && ask - bid <= Math.min(4, ask / 2)) {
      return ['BUY ' + setup, 'Early setup. The 1m and 15m spot trends and BTC taker flow agree with the 5m pullback.', setup, true];
    }
    return [setup + ' SETUP', label + '. Waiting for Kalshi bid support and a tight spread.'];
  }
  if (flip.strongSince !== null && !flip.confirmed) {
    return [side + ' LEAD FORMING', Math.floor(flip.held / 1000) + '/60 seconds at a 65%+ bid.'];
  }
  return ['WAIT', 'Watching for a trend pullback or confirmed flip.'];
}

export function startSignal(quote, side, reason, now, early = false) {
  const {bid, ask} = quote[side];
  return {
    ticker: quote.ticker, close: quote.close, side, reason, at: now, entry: ask, count: 1, fees: 0, peak: bid,
    early, follow: Math.min(70, ask + (early ? Math.max(2, ask * 0.2) : 8)),
    trail: Math.min(8, Math.max(early ? 0.5 : 2, ask * 0.12)),
    target: null, stop: Math.max(0, Math.round((bid - (early ? bid * 0.25 : Math.max(1, ask * 0.12))) * 100 - 0.5) / 100),
  };
}

export function advancePosition(position, quote, flip) {
  if (position?.ticker !== quote.ticker || position.exit) return false;
  const bid = quote[position.side].bid;
  const previousPeak = position.peak;
  position.peak = Math.max(previousPeak, bid);
  const advice = reviewPosition(position, quote, flip);
  if (advice.action === 'EXIT' || advice.action === 'TAKE PROFIT') position.exit = {...advice, bid};
  return position.peak !== previousPeak || Boolean(position.exit);
}

export function signalDisplay(signal, quote, flip, now) {
  if (signal.exit) return signal.exit;
  const advice = reviewPosition(signal, quote, flip);
  if (advice.action !== 'HOLD') return advice;
  if (now - signal.at <= ENTRY_DISPLAY_MS && quote[signal.side].ask > 0 && quote[signal.side].ask <= signal.entry) {
    return {action:'BUY ' + signal.side, reason:signal.reason};
  }
  return {action:'HOLD', reason:'Following the original signal. ' + advice.reason};
}

function mount(panel) {
  const field = key => panel.querySelector('[data-flip="' + key + '"]');
  const set = (key, value) => { const node = field(key); if (node.textContent !== value) node.textContent = value; };
  const selector = field('asset'), form = field('form');
  const actionLabel = field('action'), surface = field('surface'), sweep = field('sweep');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let signalAnimation;
  const quotes = new Map(), flips = new Map(), spot = new Map(), spotRequested = new Map();
  const key = 'banktrades:flip-watcher:v1:' + (window.__BANK_TRADES_USER_ID__ || 'local');
  const signalKey = key + ':signals';
  function readPositions(storageKey) {
    const positions = {};
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
      for (const asset of ASSETS) {
        const position = saved?.[asset];
        if (position && ['UP', 'DOWN'].includes(position.side)) positions[asset] = position;
      }
    } catch {}
    return positions;
  }
  const positions = readPositions(key), signals = readPositions(signalKey);
  function save(storageKey, values) {
    try { localStorage.setItem(storageKey, JSON.stringify(values)); } catch {}
  }
  function requestSpot(asset, now) {
    if (!SPOT_ASSETS.has(asset) || now - (spotRequested.get(asset) ?? 0) < 60_000) return;
    spotRequested.set(asset, now);
    fetch('/.netlify/functions/spot-timeframes?asset=' + encodeURIComponent(asset), {signal: AbortSignal.timeout(8000)})
      .then(r => r.ok ? r.json() : null).then(data => { if (data?.fresh) spot.set(asset, data); }).catch(() => {});
  }
  const format = value => Number.isFinite(value) ? value.toFixed(Number.isInteger(value) ? 0 : Number.isInteger(value * 10) ? 1 : 2) + '%' : '—';
  const money = new Intl.NumberFormat('en-US', {style:'currency', currency:'USD', signDisplay:'exceptZero'});
  function render() {
    if (document.hidden) return;
    const asset = selector.value, now = Date.now();
    const latest = quotes.get(asset), flip = flips.get(asset), position = positions[asset];
    const quote = latest && latest.close > now && now - latest.at <= MAX_QUOTE_AGE ? latest : null;
    requestSpot(asset, now);
    const data = spot.get(asset);
    const frames = now - data?.latestCandleAt <= 180_000 ? data?.timeframes : null;
    const remaining = quote ? quote.close - now : 0;
    const seconds = Math.ceil(remaining / 1000);
    set('round', quote ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + ' left' : 'Waiting for market');
    set('ticker', quote?.ticker ?? '');
    for (const side of ['UP', 'DOWN']) {
      set(side + 'Ask', format(quote?.[side].ask));
      set(side + 'Bid', format(quote?.[side].bid));
    }
    for (const minutes of [1, 5, 15, 60]) {
      const trend = frames?.find(f => f.minutes === minutes)?.structure;
      set('trend' + minutes, trend ? trend.trend + ' · ' + trend.zone : '—');
    }
    const liveSpot = asset === 'BTC' && now - btcSpot?.t <= 5000 ? btcSpot.price : null;
    const target = quote?.strike;
    set('target', target ? '$' + target.toLocaleString('en-US', {maximumFractionDigits: 4}) +
      (liveSpot ? ' · Coinbase ' + money.format(liveSpot - target) + ' vs. target' : '') : '—');
    const total = btcFlow?.up + btcFlow?.down;
    const flow = asset === 'BTC' && now - btcFlow?.at <= 3000 && total > 0 ? (btcFlow.up - btcFlow.down) / total * 100 : null;
    const liveAverage = target && btcFinalAverage && quote?.ticker === btcFinalAverage.ticker && now - btcFinalAverage.at <= 3000
      ? btcFinalAverage.average : null;
    set('finalAverage', liveAverage ? money.format(liveAverage - target) + ' vs. strike · Coinbase proxy' : '—');
    set('flow', flow === null ? '—' : (flow > 0 ? '+' : '') + flow.toFixed(1) + '%');
    const activePosition = position && position.close > now && (!quote || position.ticker === quote.ticker) ? position : null;
    let signal = signals[asset];
    if (quote && signal?.ticker !== quote.ticker) signal = null;
    if (!activePosition && !signal && quote) {
      const [, reason, side, early] = entryCall(quote, flip, frames, flow, remaining, now);
      if (side) {
        signal = startSignal(quote, side, reason, now, early);
        signals[asset] = signal;
        save(signalKey, signals);
      }
    }
    const tracked = activePosition ?? signal;
    let advice;
    if (tracked && quote) {
      advice = activePosition ? reviewPosition(tracked, quote, flip) : signalDisplay(tracked, quote, flip, now);
    } else if (tracked && now >= tracked.close) {
      advice = {action:'ROUND CLOSED', reason:'This contract has reached its close time.'};
    } else if (tracked) {
      advice = {action:'WAIT FOR QUOTES', reason:'Still tracking this call. Current bid and ask are unavailable.'};
    } else {
      const [action, reason] = quote ? entryCall(quote, flip, frames, flow, remaining, now) :
        ['WAIT', 'Live Kalshi bid and ask unavailable.'];
      advice = {action, reason};
    }
    const {action} = advice;
    let {reason} = advice;
    const side = tracked?.side;
    const buying = action.startsWith('BUY ');
    const selling = action === 'EXIT' || action === 'TAKE PROFIT';
    const headline = selling ? 'SELL ' + side : tracked && ['HOLD','EXIT WATCH'].includes(action) ? action + ' ' + side : action;
    const changed = actionLabel.textContent !== headline;
    set('action', headline);
    surface.dataset.tone = selling ? (action === 'EXIT' ? 'exit' : 'profit') :
      buying ? side.toLowerCase() : action === 'HOLD' || action === 'EXIT WATCH' ? 'hold' : 'wait';
    if (changed) {
      signalAnimation?.cancel();
      if (!reducedMotion.matches && (buying || selling)) {
        signalAnimation = sweep.animate([
          {transform:'translateX(-85%)', opacity:0},
          {opacity:0.24, offset:0.45},
          {transform:'translateX(85%)', opacity:0},
        ], {duration:620, easing:'ease-out'});
      }
    }
    if (buying) reason += ' Entry quote ' + format(tracked.entry) + ' or lower.';
    if (selling) reason = (action === 'TAKE PROFIT' ? 'Take profit. ' : 'Exit. ') + reason;
    if (liveAverage && remaining <= 60_000 && !tracked) {
      reason += ' Coinbase final-minute average so far is ' + money.format(liveAverage - target) + ' vs. strike.';
    }
    set('reason', reason);
    const liveBid = quote && side ? quote[side].bid : null;
    set('entryLabel', activePosition ? 'Your fill' : 'Buy signal');
    set('entryPrice', format(tracked?.entry));
    set('exitPrice', format(tracked?.exit?.bid));
    set('sellSummary', Number.isFinite(liveBid) && liveBid > 0
      ? 'Live sell bid ' + format(liveBid) + (activePosition ? ' · Est. P&L ' + money.format(proceeds(activePosition, liveBid)) : '')
      : '');
    set('position', activePosition ? 'Your fill · ' + side + ' · ' + activePosition.count + ' contracts' :
      signal ? 'Signal tracking · ' + side : 'Waiting for an entry signal');
    let exit = '—', reversal = '—';
    if (activePosition && quote) {
      const bid = quote[position.side].bid;
      if (bid > 0) exit = money.format(proceeds(position, bid));
      reversal = format(quote[opposite(position.side)].bid);
    }
    set('sell', exit);
    set('reversal', reversal);
    set('win', position ? money.format(proceeds(position, 100)) : '—');
    set('loss', position ? money.format(proceeds(position, 0)) : '—');
    field('clear').hidden = !position;
    form.querySelector('button[type="submit"]').disabled = !quote || Boolean(activePosition);
  }
  let btcSpot, btcFlow, btcFinalAverage;
  window.addEventListener('banktrades:btc-spot-tick', ({detail}) => {
    if (Number.isFinite(detail?.price) && Number.isFinite(detail?.t)) btcSpot = detail;
  });
  window.addEventListener('banktrades:btc-taker-flow', ({detail}) => { btcFlow = detail; });
  window.addEventListener('banktrades:btc-final-average', ({detail}) => { btcFinalAverage = detail; });
  window.addEventListener('banktrades:kalshi-quote', ({detail}) => {
    if (document.hidden) return;
    const asset = detail?.asset, now = Date.now();
    const quote = readFlipQuote(detail, now);
    if (!quote) return;
    if (quotes.get(asset)?.at >= quote.at) return;
    quotes.set(asset, quote);
    const flip = observeFlip(flips.get(asset), quote);
    flips.set(asset, flip);
    if (advancePosition(positions[asset], quote, flip)) save(key, positions);
    if (advancePosition(signals[asset], quote, flip)) save(signalKey, signals);
    if (selector.value === asset) render();
  });
  selector.addEventListener('change', () => { set('message', ''); render(); });
  field('clear').addEventListener('click', () => {
    delete positions[selector.value];
    save(key, positions);
    set('message', 'Tracking cleared.');
    render();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const asset = selector.value, quote = quotes.get(asset), now = Date.now();
    if (!quote || quote.close <= now || now - quote.at > MAX_QUOTE_AGE || positions[asset]?.ticker === quote.ticker || !form.reportValidity()) return;
    const input = new FormData(form);
    const read = name => input.get(name) === '' ? null : Number(input.get(name));
    const side = input.get('side'), entry = read('entry'), count = read('count'), fees = read('fees') ?? 0;
    const follow = read('follow'), trail = read('trail'), target = read('target'), stop = read('stop'), lockProfit = read('lockProfit');
    positions[asset] = {ticker: quote.ticker, close: quote.close, side, entry, count, fees, follow, trail, target, stop, lockProfit, peak: quote[side].bid};
    save(key, positions);
    set('message', 'Watching your fill on this device.');
    render();
  });
  document.addEventListener('visibilitychange', () => {
    // A period without observation must never count toward flip confirmation.
    if (document.hidden) {
      for (const [asset, flip] of flips) flips.set(asset, {...flip, candidate: null, strongSince: null, held: 0});
    } else render();
  });
  setInterval(render, 1000);
  render();
}

if (typeof document !== 'undefined') {
  const panel = document.getElementById('flipWatcher');
  if (panel) mount(panel);
}
