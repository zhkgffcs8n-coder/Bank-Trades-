import {SPOT_ASSETS, analysisEntry, createSpotTape, liveStructureTurn, observeStructureSetup, spotBookPressure} from './flip-market-reading.mjs';

const ASSETS = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'HYPE', 'ZEC'];
const MAX_QUOTE_AGE = 5000;
const STREAM_QUOTE_AGE = 1800;
const FLIP_START = 56;
const FLIP_CONFIRM = 65;
const FLIP_HOLD = 60_000;
const REENTRY_MIN_SPAN = 350;
const REENTRY_MAX_GAP = 2400;
const ENTRY_DISPLAY_MS = 12_000;
const SIGNAL_STAKE_DOLLARS = 20;
const opposite = side => side === 'UP' ? 'DOWN' : 'UP';
const freshQuote = (quote, now) => quote && quote.close > now &&
  now - quote.at <= (quote.fromStream ? STREAM_QUOTE_AGE : MAX_QUOTE_AGE) ? quote : null;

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

export function readFlipBook(book, now) {
  const asset = /^KX([A-Z]+)15M-/.exec(book?.ticker)?.[1];
  if (!ASSETS.includes(asset) || !Number.isFinite(book.receivedAt) || book.receivedAt > now + 2000 ||
      now - book.receivedAt > STREAM_QUOTE_AGE || !(book.expiresAt > now && book.expiresAt <= now + 900_000) ||
      ![book.yesBid, book.noBid].every(bid => Number.isFinite(bid) && bid > 0 && bid < 100) ||
      book.yesBid + book.noBid >= 100) return null;
  const ask = bid => Math.round((100 - bid) * 100) / 100;
  return {
    asset, ticker: book.ticker, close: book.expiresAt, at: book.receivedAt, fromStream: true,
    // Both prices are positive-size top levels in the relay's validated book.
    UP: {bid: book.yesBid, ask: ask(book.noBid), hasAskLiquidity: true},
    DOWN: {bid: book.noBid, ask: ask(book.yesBid), hasAskLiquidity: true},
  };
}

export function signalReturn(signal, liveBid) {
  const bid = signal?.exit?.bid ?? liveBid;
  if (!(signal?.entry > 0) || !(Number.isFinite(bid) && bid > 0)) return null;
  return (bid - signal.entry) / signal.entry;
}

export function signalEstimate(signal, liveBid) {
  const rate = signalReturn(signal, liveBid);
  if (rate === null) return null;
  const stake = signal.stake ?? SIGNAL_STAKE_DOLLARS;
  return {stake, rate, profit: stake * rate};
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

function heldDirection(quote, flip, side) {
  return (side === 'UP' || side === 'DOWN') && flip.confirmed === side &&
    flip.held >= FLIP_HOLD && quote[side].bid >= FLIP_CONFIRM;
}

const proceeds = (position, bid) => (bid - position.entry) * position.count / 100 - position.fees;
const trailed = (position, peak) => peak >= position.follow ||
  (position.lockProfit != null && proceeds(position, peak) >= position.lockProfit);

export function reviewPosition(position, quote, flip, structureTrend) {
  if (quote.ticker !== position.ticker) return {action: 'ROUND CLOSED', reason: 'Check Kalshi for the fill or settlement.'};
  if (position.exit) return position.exit;
  const bid = quote[position.side].bid;
  const otherSide = opposite(position.side);
  const opposingBid = quote[otherSide].bid;
  if (bid <= 0) return {action: 'NO CASH-OUT BID', reason: 'Kalshi has no positive bid for this side.'};
  const peak = position.peak ?? position.entry;
  // A cheap entry can begin against the favorite. A confirmed move with opposing spot structure invalidates it.
  const opposingPressure = !position.early || peak >= FLIP_START || flip.flippedAt > position.at ||
    structureTrend === otherSide;
  if (opposingPressure && heldDirection(quote, flip, otherSide)) {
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

export function entryCall(quote, flip, frames, flow, remaining, now, context) {
  if (remaining <= 30_000) return ['WAIT', 'Kalshi settles on a benchmark average. A last-second spot cross can differ from settlement.'];
  if (remaining <= 60_000) return ['WAIT', 'The final benchmark averaging window is underway.'];
  const side = flip.candidate;
  const frame = frames?.find(f => f.minutes === 5)?.structure;
  const slow = frames?.find(f => f.minutes === 15)?.structure;
  const fast = frames?.find(f => f.minutes === 1)?.structure;
  // The 1m range breakdown is price structure. It does not require the separate 60-second quote flip.
  const rangeBreakSetup = fast?.trend === 'RANGE' && fast.zone === 'discount' && typeof fast.breakdown === 'boolean' &&
    frame?.trend === 'DOWN' && frame.zone === 'premium' &&
    slow?.trend === 'RANGE' && slow.zone === 'premium';
  if (rangeBreakSetup) {
    if (!fast.breakdown) return ['WAIT', 'Watching for a break below the 1m range.'];
    const {bid, ask} = quote.DOWN;
    if (bid >= FLIP_START && ask >= bid && ask - bid <= 4 && ask < 95) {
      return ['BUY DOWN', 'Price broke below the 1m range in a 5m downtrend. The 15m structure and live DOWN quote support the entry.', 'DOWN'];
    }
    return ['WAIT', 'Price broke below the 1m range. Waiting for a usable DOWN quote.'];
  }
  const alignedConfirmation = frame?.trend === side && heldDirection(quote, flip, side);
  const recentFlip = flip.flippedAt && now - flip.flippedAt <= 60_000 &&
    side && side === flip.confirmed && quote[side].bid >= FLIP_CONFIRM;
  if (recentFlip && frame?.trend === opposite(side)) {
    return ['WAIT', 'The 5m spot trend still supports ' + frame.trend + ' after the ' + side + ' flip.'];
  }
  if (alignedConfirmation || recentFlip) {
    const {ask, bid} = quote[side];
    const reason = side + ' held a 65%+ bid for a full minute.' +
      (alignedConfirmation ? ' The 5m spot trend agrees.' : '');
    if (ask < 95 && ask - bid <= 4) return ['BUY ' + side, reason, side];
    const blocker = ask >= 95 ? 'The buy ask is already ' + ask.toFixed(1) + '%.' : 'The spread is too wide.';
    return ['WAIT', side + ' flip confirmed after 60 seconds at a 65%+ bid. ' + blocker];
  }
  const sequence = context?.sequence;
  if (sequence && sequence.ticker === quote.ticker) {
    if (sequence.pullbackAt === null) return ['WAIT', 'Strong ' + sequence.side + ' move. Watching for a pullback.'];
    if (slow?.zone !== 'premium') return ['WAIT', 'Pullback detected. Watching the 15m structure for confirmation.'];
    const {side:entrySide} = sequence;
    const {bid, ask, askSize, hasAskLiquidity} = quote[entrySide];
    const direction = entrySide === 'UP' ? 1 : -1;
    const flowAgainst = Number.isFinite(flow) && direction * flow <= -20;
    if (context.turn === entrySide && !flowAgainst && (hasAskLiquidity || askSize > 0) &&
        bid > 0 && ask <= 85 && ask - bid <= Math.min(4, ask / 2)) {
      return ['BUY ' + entrySide, 'Pullback turned ' + entrySide + ' with 15m structure confirmation.', entrySide, bid < FLIP_START];
    }
    return ['WAIT', '15m structure confirms the pullback. Waiting for a live turn and a tight quote.'];
  }
  const bearishAgreement = frame?.trend === 'DOWN' && frame.zone === 'discount' &&
    slow?.trend === 'DOWN' && slow.zone === 'premium';
  const rangeSide = frame?.trend !== 'RANGE' ? null :
    frame.zone === 'premium' ? 'DOWN' : frame.zone === 'discount' ? 'UP' : null;
  const setup = rangeSide ?? (frame?.trend === 'UP' && frame.zone === 'discount' ? 'UP' :
    frame?.trend === 'DOWN' && (frame.zone === 'premium' || bearishAgreement) ? 'DOWN' : null);
  if (setup) {
    const {bid, ask, askSize, hasAskLiquidity} = quote[setup];
    const label = rangeSide ? (rangeSide === 'DOWN' ? 'Price is in the upper half of its 5m range' : 'Price is in the lower half of its 5m range') :
      setup === 'UP' ? '5m uptrend pulled back' :
        bearishAgreement ? '5m and 15m downside setups agree' : '5m downtrend bounced';
    const direction = setup === 'UP' ? 1 : -1;
    const flowAgainst = Number.isFinite(flow) && direction * flow <= -20;
    if (context?.turn === setup && !flowAgainst && (hasAskLiquidity || askSize > 0) &&
        bid > 0 && ask <= 85 && ask - bid <= Math.min(4, ask / 2)) {
      const confirmation = setup === 'UP' ? 'Price started rising again.' : 'Price started falling again.';
      return ['BUY ' + setup, label + '. ' + confirmation, setup, bid < FLIP_START];
    }
    if (rangeSide) {
      return ['WAIT', label + '. Looking for a live turn and a tight quote.'];
    }
    if (side === setup && bid > 0 && ask - bid <= 4 && ask < 95) {
      return ['BUY ' + setup, label + '. Kalshi bids support ' + setup + '.', setup];
    }
    if (fast?.trend === setup && (setup === 'UP' || slow?.trend === 'DOWN') &&
        (setup === 'UP' ? flow >= 20 : flow <= -20) && bid > 0 &&
        (hasAskLiquidity || askSize > 0) && ask <= 40 && ask - bid <= Math.min(4, ask / 2)) {
      return ['BUY ' + setup, label + '. Short-term momentum and spot order flow support ' + setup + '.', setup, true];
    }
    const aligned = analysisEntry(quote, frames, context) ?? analysisEntry(quote, frames, context?.perpetual);
    if (aligned?.[2] === setup) return aligned;
    return ['WAIT', label + '. Waiting for the price to turn or stronger confirmation.'];
  }
  const analysis = analysisEntry(quote, frames, context) ?? analysisEntry(quote, frames, context?.perpetual);
  if (analysis) return analysis;
  if (flip.confirmed && side && side !== flip.confirmed) {
    const progress = flip.strongSince === null ? 'Needs a 65% bid' : Math.floor(flip.held / 1000) + '/60 seconds above the threshold';
    return ['WAIT', side + ' is starting to flip. ' + progress + '.'];
  }
  if (flip.strongSince !== null && !flip.confirmed) {
    return ['WAIT', side + ' has held a 65%+ bid for ' + Math.floor(flip.held / 1000) + '/60 seconds.'];
  }
  return ['WAIT', 'Watching for a trend pullback or confirmed flip.'];
}

export function startSignal(quote, side, reason, now, early = false) {
  const {bid, ask} = quote[side];
  return {
    ticker: quote.ticker, close: quote.close, side, reason, at: now, entry: ask, count: 1, fees: 0, peak: bid, stake: SIGNAL_STAKE_DOLLARS,
    early, follow: Math.min(70, ask + (early ? Math.max(2, ask * 0.2) : 8)),
    trail: Math.min(8, Math.max(early ? 0.5 : 2, ask * 0.12)),
    target: null, stop: Math.max(0, Math.round((bid - (early ? bid * 0.25 : Math.max(1, ask * 0.12))) * 100 - 0.5) / 100),
  };
}

export function advancePosition(position, quote, flip, structureTrend) {
  if (position?.ticker !== quote.ticker || position.exit) return false;
  const bid = quote[position.side].bid;
  const previousPeak = position.peak;
  position.peak = Math.max(previousPeak, bid);
  const advice = reviewPosition(position, quote, flip, structureTrend);
  if (advice.action === 'EXIT' || advice.action === 'TAKE PROFIT') position.exit = {...advice, bid, at:quote.at};
  return position.peak !== previousPeak || Boolean(position.exit);
}

export function observeReentry(previous, signal, quote) {
  if (!signal?.exit || signal.ticker !== quote.ticker ||
      quote.at <= (signal.exit.at ?? signal.at ?? 0) || quote.close - quote.at <= 60_000) return null;
  const side = opposite(signal.side);
  const {bid, ask} = quote[side];
  if (!(bid >= FLIP_CONFIRM && ask >= bid && ask < 95 && ask - bid <= 4)) return null;
  const continues = previous?.ticker === quote.ticker && previous.side === side &&
    previous.exit === signal.exit && quote.at > previous.at && quote.at - previous.at <= REENTRY_MAX_GAP;
  const since = continues ? previous.since : quote.at;
  return {ticker:quote.ticker, side, exit:signal.exit, at:quote.at, since, ready:quote.at - since >= REENTRY_MIN_SPAN};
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
  const selector = field('asset');
  const actionLabel = field('action'), surface = field('surface'), sweep = field('sweep');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let signalAnimation;
  const quotes = new Map(), markets = new Map(), flips = new Map(), spot = new Map(), spotRequested = new Map();
  let btcRelayQuote;
  const reentries = new Map();
  const tape = createSpotTape(), books = new Map(), bookRequested = new Map(), spotTicks = new Map(), recentSpot = new Map(), sequences = new Map();
  let btcPerps;
  function requestBook(asset, now) {
    if (!SPOT_ASSETS.has(asset) || now - (bookRequested.get(asset) ?? 0) < 4000) return;
    bookRequested.set(asset, now);
    fetch('https://api.exchange.coinbase.com/products/' + asset + '-USD/book?level=1', {signal:AbortSignal.timeout(3500), cache:'no-store'})
      .then(r => r.ok ? r.json() : null).then(data => {
        const pressure = spotBookPressure(data);
        if (pressure === null) return;
        books.set(asset, {at:now, pressure});
        if (selector.value === asset) render();
      }).catch(() => {});
  }
  const signalKey = 'banktrades:flip-watcher:v1:' + (window.__BANK_TRADES_USER_ID__ || 'local') + ':signals';
  const signals = {};
  try {
    const saved = JSON.parse(localStorage.getItem(signalKey) || '{}');
    for (const asset of ASSETS) {
      const signal = saved?.[asset];
      if (signal && ['UP', 'DOWN'].includes(signal.side)) signals[asset] = signal;
    }
  } catch {}
  function saveSignals() {
    try { localStorage.setItem(signalKey, JSON.stringify(signals)); } catch {}
  }
  function requestSpot(asset, now) {
    if (!SPOT_ASSETS.has(asset) || now - (spotRequested.get(asset) ?? 0) < 60_000) return;
    spotRequested.set(asset, now);
    fetch('/.netlify/functions/spot-timeframes?asset=' + encodeURIComponent(asset), {signal: AbortSignal.timeout(8000)})
      .then(r => r.ok ? r.json() : null).then(data => {
        if (data?.fresh) {
          spot.set(asset, data);
          if (selector.value === asset) render();
        }
      }).catch(() => {});
  }
  const format = value => Number.isFinite(value) ? value.toFixed(Number.isInteger(value) ? 0 : Number.isInteger(value * 10) ? 1 : 2) + '%' : '—';
  const roi = new Intl.NumberFormat('en-US', {style:'percent', maximumFractionDigits:1, signDisplay:'exceptZero'});
  const money = new Intl.NumberFormat('en-US', {style:'currency', currency:'USD', signDisplay:'exceptZero'});
  function render() {
    if (document.hidden) return;
    const asset = selector.value, now = Date.now();
    const quote = freshQuote(quotes.get(asset), now), flip = flips.get(asset);
    const market = markets.get(asset);
    const listing = quote ?? freshQuote(market, now);
    const relay = asset === 'BTC' ? freshQuote(btcRelayQuote, now) : null;
    const displayQuote = relay && !listing?.fromStream && (!listing ||
      (relay.close >= listing.close && relay.at >= listing.at)) ? relay : listing;
    requestSpot(asset, now);
    requestBook(asset, now);
    const data = spot.get(asset);
    const tick = spotTicks.get(asset);
    const liveSpot = tick && now - tick.t <= 3000 ? tick.price : null;
    const frames = now - data?.latestCandleAt <= 180_000 ? data.timeframes?.map(frame => {
      const structure = frame.structure;
      if (!(liveSpot > 0 && structure?.midpoint > 0)) return frame;
      const zone = liveSpot > structure.midpoint ? 'premium' : liveSpot < structure.midpoint ? 'discount' : 'equilibrium';
      return {...frame, structure:{
        ...structure, zone,
        breakdown: frame.minutes === 1 && structure.rangeLow > 0 ? liveSpot < structure.rangeLow : structure.breakdown,
      }};
    }) : null;
    const remaining = quote ? quote.close - now : 0;
    const seconds = displayQuote ? Math.ceil((displayQuote.close - now) / 1000) : 0;
    set('round', displayQuote ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + ' left' : 'Waiting for market');
    set('ticker', displayQuote?.ticker ?? '');
    for (const side of ['UP', 'DOWN']) {
      set(side + 'Ask', format(displayQuote?.[side].ask));
      set(side + 'Bid', format(displayQuote?.[side].bid));
    }
    for (const minutes of [1, 5, 15, 60]) {
      const trend = frames?.find(f => f.minutes === minutes)?.structure;
      set('trend' + minutes, trend?.trend ?? '—');
    }
    const target = quote?.strike ?? (quote?.ticker === market?.ticker ? market?.strike : null);
    set('target', target ? '$' + target.toLocaleString('en-US', {maximumFractionDigits: 4}) +
      (liveSpot ? ' · Coinbase ' + money.format(liveSpot - target) + ' vs. target' : '') : '—');
    const total = btcFlow?.up + btcFlow?.down;
    const fallbackFlow = asset === 'BTC' && now - btcFlow?.at <= 3000 && total > 0 ? (btcFlow.up - btcFlow.down) / total * 100 : null;
    const spotFlow = tape.summarize(asset, now);
    const book = books.get(asset);
    const perps = asset === 'BTC' && now - btcPerps?.observedAt < 90_000 ? btcPerps : null;
    const perpFlow = window => perps?.slices?.find(row => row.window === window)?.delta;
    const previousSequence = sequences.get(asset);
    const sequence = quote && liveSpot && now - tick.t <= 2000
      ? observeStructureSetup(previousSequence, quote.ticker, frames, tick.t)
      : previousSequence?.ticker === quote?.ticker ? previousSequence : null;
    if (quote && liveSpot && now - tick.t <= 2000) {
      if (sequence) sequences.set(asset, sequence);
      else sequences.delete(asset);
    }
    const context = {
      sequence,
      turn: liveStructureTurn(recentSpot.get(asset), now),
      short: spotFlow[30]?.delta ?? fallbackFlow, five:spotFlow[300]?.delta, fifteen:spotFlow[900]?.delta,
      book: now - book?.at <= 6500 ? book.pressure : null,
      perpetual: perps && now - perps.observedAt <= 45_000 ? {
        source:'perpetual', five:perpFlow('5m'), fifteen:perpFlow('15m'), book:perps.book?.imbalance,
      } : null,
    };
    const liveAverage = target && btcFinalAverage && quote?.ticker === btcFinalAverage.ticker && now - btcFinalAverage.at <= 3000
      ? btcFinalAverage.average : null;
    set('finalAverage', liveAverage ? money.format(liveAverage - target) + ' vs. strike · Coinbase proxy' : '—');
    const showDelta = value => Number.isFinite(value) ? roi.format(value / 100) : '—';
    set('flow', showDelta(context.short));
    set('flow5', showDelta(context.five ?? perpFlow('5m')));
    set('flow15', showDelta(context.fifteen ?? perpFlow('15m')));
    set('book', showDelta(context.book));
    set('flowSource', perps && (!Number.isFinite(context.five) || !Number.isFinite(context.fifteen)) ? 'Longer flow uses ' + perps.source + ' where spot history is still loading.' : '');
    const whaleNet = spotFlow[900]?.whaleNet ?? perps?.slices?.find(row => row.window === '15m')?.whales?.net;
    set('whales', Number.isFinite(whaleNet) ? money.format(whaleNet) : '—');
    set('positioning', Number.isFinite(perps?.longShort) ? perps.longShort.toFixed(2) + ' long/short' : '—');
    let signal = signals[asset];
    if (quote && signal?.ticker !== quote.ticker) signal = null;
    if (!signal && quote) {
      const [, reason, side, early] = entryCall(quote, flip, frames, context.short, remaining, now, context);
      if (side) {
        signal = startSignal(quote, side, reason, now, early);
        signals[asset] = signal;
        saveSignals();
      }
    }
    let advice;
    if (signal && quote) {
      advice = signalDisplay(signal, quote, flip, now);
    } else if (signal && now >= signal.close) {
      advice = {action:'ROUND CLOSED', reason:'This contract has reached its close time.'};
    } else if (signal?.exit) {
      advice = signal.exit;
    } else if (signal) {
      advice = {action:'WAIT FOR QUOTES', reason:displayQuote?.ticker === signal.ticker
        ? 'Still tracking this call. The bid is available while the signal feed reconnects.'
        : 'Still tracking this call. Current bid and ask are unavailable.'};
    } else {
      const [action, reason] = quote ? entryCall(quote, flip, frames, context.short, remaining, now, context) :
        ['WAIT', 'Live Kalshi bid and ask unavailable.'];
      advice = {action, reason};
    }
    const {action} = advice;
    let {reason} = advice;
    const side = signal?.side;
    const buying = action.startsWith('BUY ');
    const selling = action === 'EXIT' || action === 'TAKE PROFIT';
    const headline = selling ? 'SELL ' + side : signal && ['HOLD','EXIT WATCH'].includes(action) ? action + ' ' + side : action;
    const changed = actionLabel.textContent !== headline;
    set('action', headline);
    surface.dataset.tone = selling ? 'exit' :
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
    if (buying) reason += ' Entry quote ' + format(signal.entry) + ' or lower.';
    if (selling) {
      reason = (action === 'TAKE PROFIT' ? 'Take profit. ' : 'Exit. ') + reason;
      const next = reentries.get(asset);
      if (next?.ticker === signal.ticker) reason += ' Checking a possible flip to ' + next.side + '.';
    }
    if (liveAverage && remaining <= 60_000 && !signal) {
      reason += ' Coinbase final-minute average so far is ' + money.format(liveAverage - target) + ' vs. strike.';
    }
    set('reason', reason);
    const matchingQuote = signal && displayQuote?.ticker === signal.ticker ? displayQuote : null;
    const bid = matchingQuote?.[side].bid;
    const liveBid = bid > 0 ? bid : null;
    const estimate = signalEstimate(signal, liveBid);
    set('entryPrice', format(signal?.entry));
    const streaming = matchingQuote?.fromStream && !matchingQuote.fromSnapshot;
    set('liveBidLabel', matchingQuote && !streaming ? 'Snapshot bid' : 'Live bid');
    set('liveBid', format(liveBid));
    set('exitPrice', format(signal?.exit?.bid));
    const returnLabel = signal?.exit ? 'Sell est. P&L' : streaming ? 'Live est. P&L' : 'Est. P&L';
    set('returnLabel', returnLabel + ' on $' + (estimate?.stake ?? SIGNAL_STAKE_DOLLARS));
    set('signalProfit', estimate ? money.format(estimate.profit) : '—');
    set('signalReturn', estimate ? roi.format(estimate.rate) + ' before fees' : '');
    field('signalProfit').dataset.result = estimate?.profit > 0 ? 'gain' : estimate?.profit < 0 ? 'loss' : 'flat';
    const previous = signal?.previousSell;
    set('previousSell', previous ? 'Previous signal: SELL ' + previous.side + ' at ' + format(previous.bid) +
      (Number.isFinite(previous.profit) ? ' · ' + money.format(previous.profit) + ' before fees' : '') : '');
  }
  let btcFlow, btcFinalAverage;
  window.addEventListener('banktrades:spot-price', ({detail}) => {
    const {asset,t,price} = detail ?? {};
    if (!SPOT_ASSETS.has(asset) || !(Number.isFinite(price) && price > 0) ||
        !Number.isFinite(t) || t < (spotTicks.get(asset)?.t ?? 0)) return;
    spotTicks.set(asset, detail);
    const history = (recentSpot.get(asset) ?? []).filter(tick => tick.t >= t - 12_000);
    if (Math.floor((history.at(-1)?.t ?? 0) / 1000) === Math.floor(t / 1000)) history.pop();
    history.push(detail);
    recentSpot.set(asset, history);
    if (selector.value === asset) render();
  });
  window.addEventListener('banktrades:spot-trades', ({detail}) => {
    if (!document.hidden && tape.push(detail, Date.now())) render();
  });
  window.addEventListener('banktrades:spot-trades-reset', () => { tape.reset(); spotTicks.clear(); recentSpot.clear(); sequences.clear(); });
  window.addEventListener('banktrades:btc-perp-context', ({detail}) => {
    btcPerps = detail;
    if (selector.value === 'BTC') render();
  });

  window.addEventListener('banktrades:btc-taker-flow', ({detail}) => {
    btcFlow = detail;
    if (selector.value === 'BTC') render();
  });
  window.addEventListener('banktrades:btc-final-average', ({detail}) => { btcFinalAverage = detail; });
  function acceptQuote(asset, quote, now) {
    const old = quotes.get(asset);
    if (old && (quote.close < old.close || quote.at < old.at ||
        (quote.at === old.at && (!quote.fromStream || old.fromStream)))) return;
    if (old?.fromStream && !quote.fromStream && old.ticker === quote.ticker && now - old.at <= STREAM_QUOTE_AGE) return;
    quotes.set(asset, quote);
    const flip = observeFlip(flips.get(asset), quote);
    flips.set(asset, flip);
    const signal = signals[asset];
    const data = spot.get(asset);
    const structureTrend = now - data?.latestCandleAt <= 180_000
      ? data.timeframes?.find(frame => frame.minutes === 5)?.structure?.trend : null;
    if (advancePosition(signal, quote, flip, structureTrend)) saveSignals();
    const reentry = observeReentry(reentries.get(asset), signal, quote);
    if (reentry?.ready && quote.close - now > 60_000) {
      const side = reentry.side;
      const next = startSignal(quote, side, 'Flip confirmed after SELL ' + signal.side + '. Two fresh quotes support ' + side + '.', now);
      next.previousSell = {side:signal.side, bid:signal.exit.bid, profit:signalEstimate(signal, null)?.profit};
      signals[asset] = next;
      reentries.delete(asset);
      saveSignals();
    } else if (reentry) {
      reentries.set(asset, reentry);
    } else {
      reentries.delete(asset);
    }
    if (selector.value === asset) render();
  }
  window.addEventListener('banktrades:kalshi-quote', ({detail}) => {
    if (document.hidden) return;
    const now = Date.now();
    const quote = readFlipQuote(detail, now);
    if (!quote) return;
    const previous = markets.get(detail.asset);
    if (!previous || (quote.close >= previous.close && quote.at > previous.at)) markets.set(detail.asset, quote);
    acceptQuote(detail.asset, quote, now);
  });
  window.addEventListener('banktrades:kalshi-stream-quote', ({detail}) => {
    if (document.hidden) return;
    const now = Date.now(), book = readFlipBook(detail, now);
    if (book) acceptQuote(book.asset, book, now);
  });
  window.addEventListener('banktrades:btc-orderbook-quote', ({detail}) => {
    if (document.hidden) return;
    if (detail === null) {
      btcRelayQuote = null;
    } else {
      const book = readFlipBook(detail, Date.now());
      if (book?.asset !== 'BTC' || (btcRelayQuote && (book.at < btcRelayQuote.at || book.close < btcRelayQuote.close))) return;
      btcRelayQuote = {...book, fromSnapshot:detail.source === 'REST'};
    }
    if (selector.value === 'BTC') render();
  });
  window.addEventListener('banktrades:kalshi-stream-unavailable', ({detail:ticker}) => {
    for (const [asset, quote] of quotes) {
      if (quote.fromStream && (!ticker || ticker === quote.ticker)) {
        quotes.delete(asset);
        reentries.delete(asset);
        const flip = flips.get(asset);
        if (flip) flips.set(asset, {...flip, candidate:null, strongSince:null, held:0});
        if (selector.value === asset) render();
      }
    }
  });
  selector.addEventListener('change', render);
  document.addEventListener('visibilitychange', () => {
    // A period without observation must never count toward flip confirmation.
    if (document.hidden) {
      sequences.clear();
      reentries.clear();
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
