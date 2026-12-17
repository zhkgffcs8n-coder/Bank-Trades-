# BANK TRADES PRO V2 — isolated Netlify rebuild

## Isolation contract
- V2 uses separate Netlify Function names, a separate Blobs namespace, separate encrypted Kalshi credential records, and a separate dashboard route.
- V2 must not read, migrate, overwrite, or delete V1 intents, fills, trade history, locks, or positions.
- V1 remains untouched and STOPPED while V2 is developed.
- No worker or order submission is enabled by default.

## Release gates
1. Build and unit tests pass.
2. Owner-only V2 credential enrollment encrypts the key in a V2-only store and verifies Kalshi balance using a signed read-only request.
3. Fresh complete exchange snapshots reconcile positions, resting orders, fills, and account balance. The UI may display FLAT / POSITION CLOSED only after a snapshot no older than 10 seconds proves zero positions and zero resting orders.
4. V2 paper mode runs through full signal, risk, order simulation, exit, and reconciliation tests.
5. A separately reviewed live execution implementation must enforce the hard limits in `src/btp-v2-core.mjs`, idempotent client order IDs, one open position, and manual STOP.
6. Live execution remains disabled until all tests and live read-only checks pass.

## Current implementation
The initial V2 core and tests establish isolated empty state, fail-closed flat verification, and a start gate. No live order submission is implemented in this initial scaffold.

## Continuous round operation requirement
- One explicit START begins a persistent session; the worker continuously discovers and evaluates each new 15-minute round without requiring a manual re-arm at rollover.
- The session remains active until the user presses STOP or a hard safety condition requires an automatic pause.
- No stale local lock, old round identifier, or previous-round state may block the next round after verified flat reconciliation. Round state is keyed by exchange ticker/round ID and expires when that round is settled/closed.
- Continuous scanning does not mean unconditional order placement. A new entry still requires fresh market data, verified Kalshi authentication/account snapshot, confirmed flat exposure, available risk budget, valid market, and idempotent order handling. Failed external dependencies cause a visible, actionable pause and automatic retry with backoff; they must never be bypassed.
- A position or resting order in the exchange blocks a second entry. Daily spend/loss and maximum exposure limits remain hard stops.

## Open-position continuity
- An open position MUST NOT stop, pause, or disarm the continuous session. The worker continues market monitoring, position protection, round discovery, and round evaluation across rollover.
- Preserve the one-open-position limit: while exposure exists, the bot must not stack another entry. It may evaluate and record the next round's signals, but entries remain gated until the existing position is closed/settled and a fresh Kalshi snapshot verifies flatness.
- If an open position is held across multiple rounds, continue managing the actual held contract by its original ticker while independently monitoring the current round. Never confuse the new round ticker with the existing position ticker.
- Account/auth/data failures pause new entries and surface an actionable error; they do not silently mark the position flat or erase the running session.
