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
