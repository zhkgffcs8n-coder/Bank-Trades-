export const PRO_SCALPER_ASSETS = Object.freeze(['BTC','ETH','SOL','XRP','DOGE','BNB','HYPE','ZEC']);
export function validProScalperCall(row, now=Date.now()) {
  return !!row && PRO_SCALPER_ASSETS.includes(row.asset) &&
    typeof row.ticker==='string' && row.ticker.startsWith('KX'+row.asset+'15M-') &&
    ['up','down'].includes(row.side) && Number.isFinite(row.entry) && row.entry>0 && row.entry<100 &&
    Number.isSafeInteger(row.at) && row.at>0 && row.at<=now+30000 && now-row.at<=86400000 &&
    Number.isSafeInteger(row.expiresAt) && row.expiresAt>row.at && row.expiresAt<=row.at+900000;
}
export function settleProScalperCall(row, outcome, now=Date.now()) {
  if (!validProScalperCall(row, now) || !['yes','no'].includes(outcome) ||
      row.result!=='PENDING' || now<row.expiresAt) return null;
  const won=(row.side==='up')===(outcome==='yes');
  return {...row,result:won?'WIN':'LOSS',outcome,settledAt:now,
    verification:'STRICT_FINALIZED_BINARY_V1'};
}
