export function activeBtcCall(position, now) {
  return position?.expiresAt > now ? position : null;
}

export async function lockBtcCall(store, key, proposal, clock = Date.now) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const row = await store.getWithMetadata(key, { type: 'json' });
    const now = clock();
    const current = activeBtcCall(row?.data, now);
    const { ticker, expiresAt, side, entry, exitBid } = proposal;
    if (expiresAt <= now || expiresAt > now + 900000) return current;

    let next;
    if (exitBid === undefined) {
      if (current) return current;
      next = { ticker, expiresAt, side, entry, entryAt: now, exit: null };
    } else {
      if (!current || current.ticker !== ticker || current.expiresAt !== expiresAt ||
          current.side !== side || current.entry !== entry || current.exit ||
          now - current.entryAt < 1000) return current;
      next = { ...current, exit: 'TAKE PROFIT', exitBid, exitAt: now };
    }

    const result = await store.setJSON(key, next, row ? { onlyIfMatch: row.etag } : { onlyIfNew: true });
    if (result.modified) return next;
  }
  throw new Error('Concurrent BTC Scalper call update');
}

export function parseBtcCallProposal(input, now) {
  const { ticker, expiresAt, side, entry, exitBid } = input ?? {};
  if (typeof ticker !== 'string' || !/^KXBTC15M-[A-Z0-9-]{1,48}$/.test(ticker) ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + 900000 ||
      !['up', 'down'].includes(side) || !Number.isFinite(entry) || entry < 35 || entry > 80 ||
      (exitBid !== undefined && (!Number.isFinite(exitBid) || exitBid <= entry || exitBid >= 100))) return null;
  return { ticker, expiresAt, side, entry, exitBid };
}
