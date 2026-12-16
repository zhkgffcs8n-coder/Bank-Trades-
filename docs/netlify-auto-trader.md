# Netlify-native auto trader

## Architecture

The live execution service is hosted by Netlify and does not call the Railway worker.

- `netlify-auto-trader-control`: owner-only status, manual START, STOP, emergency STOP, account reconcile, limit configuration, and Pro Scalper signal intake.
- `netlify-auto-trader-runner`: Netlify scheduled function, once per minute, for position monitoring and recovery ticks.
- `lib/netlify-auto-trader.mjs`: Netlify-native runtime, encrypted Kalshi credential reader, fresh independent state, and independent heartbeats.
- Netlify Blobs store: `bank-trades-netlify-auto-trader-v1`. This is separate from the previous live-execution store and the Railway worker heartbeat.
- `btc-lock-radar.js` and the dashboard event bridge forward official Pro Scalper decisions to the new Netlify control endpoint.

## Manual operation

The dashboard's START LIVE button calls `/.netlify/functions/netlify-auto-trader-control` with an explicit real-money confirmation. START requires a fresh complete production Kalshi account snapshot and successful reconciliation before the state can be armed. STOP writes the stop fence before attempting exchange cancellation.

A Pro Scalper event is accepted only when it is authenticated, correctly scoped to a supported 15-minute ticker, no more than 10 seconds old, and the account is armed. Duplicate events are rejected. Orders use the exchange index carried by the current Kalshi market quote.

## Server-side limits

The Netlify control endpoint clamps limits to:
- $1 maximum per order
- $5 maximum daily spend
- $3 maximum daily loss
- one open position

The shared execution engine also enforces its $5 maximum exposure, fresh quote/signal/account snapshot requirements, intent persistence before submission, stop fencing, and exchange reconciliation.

## Heartbeats and cadence

The owner heartbeat is stored at `heartbeat/{ownerId}`; the scheduler heartbeat is stored at `scheduler-heartbeat`. Both are written directly by Netlify functions and do not require a Railway token or a Railway heartbeat URL.

Netlify scheduled functions run at one-minute cadence. Fresh Pro Scalper events cause an immediate Netlify execution attempt. The Pro Scalper signal-generation script currently runs in the dashboard browser; therefore the dashboard must remain open for new entry signals to be generated. The scheduled Netlify runner can continue monitoring and managing an already-open bot position after the dashboard closes, but it does not independently recreate the browser-side Pro Scalper signal calculation.

## Deployment requirements

- Netlify Functions and Netlify Blobs enabled for the site.
- Existing `KALSHI_CREDENTIAL_ENCRYPTION_KEY` configured in Netlify.
- A fresh, valid production Kalshi key pair stored through the owner's encrypted credential screen.
- A successful preview build, full regression suite, and exchange-side Demo lifecycle verification before production activation.

Do not paste Kalshi private keys into source files, commit history, or chat. Do not treat a successful Netlify deployment as proof that Kalshi accepted an order; verify the returned exchange order ID and subsequent fills.
