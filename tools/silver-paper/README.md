# Kalshi Silver 15-Minute Paper Bot

This standalone Node.js worker collects paper results for Kalshi's KXSILVER15M series. It reads market data and simulates one contract per qualifying round. It uses the Metal.Index.SILVER/USD feed over Kalshi's Pyth channel and holds each simulated position until Kalshi publishes the result.

## Run with live market data

Use Node.js 22.13 or later, a separate Kalshi market-data key, and existing access to Kalshi's Pyth WebSocket channel. Kalshi lists a monthly charge for that channel. Check your access before running this mode. Keep the PEM file, database and capture outside the Git checkout.

```sh
cd tools/silver-paper
npm install --no-package-lock
SILVER_KALSHI_KEY_ID="your-market-data-key-id" \
SILVER_KALSHI_KEY_FILE="/absolute/private/path/kalshi-market-data.pem" \
SILVER_CAPTURE_PATH="/absolute/private/path/silver-snapshots.ndjson" \
node silver-paper.cjs live /absolute/private/path/silver-paper.sqlite
```

The capture path is optional. Use a fresh capture file with a fresh ledger if you want replay to reproduce the whole run. Each line captures the timestamp, market, order book and recent Pyth ticks for a decision, or Kalshi's eventual result. The SQLite ledger retains simulated entries and settlements across restarts. Run a single collector per capture file.

## Score or replay

```sh
node silver-paper.cjs score /absolute/private/path/silver-paper.sqlite
node silver-paper.cjs replay /absolute/private/path/silver-snapshots.ndjson
```

Replay uses chronological captures and requires no credentials or dependencies. The score reports settled wins, losses, pending entries, win rate, net dollars after estimated entry fees, and maximum drawdown in round order.

The worker checks the last minute of each round and stops entering seven seconds before close. It requires recent silver ticks, a sustained move away from the strike relative to recent volatility, sufficient displayed depth, and a spread of at most five percentage points. It skips offers above 85% including the estimated fee. A second quote at the same or better price confirms a simulated entry. REST round and book snapshots can lag exchange state. A displayed quote and two observations are assumptions about simulated execution. Treat the starting thresholds as research parameters and measure out-of-sample results with a separate capture.

[Kalshi silver markets](https://kalshi.com/markets/kxsilver15m) · [Pyth value channel](https://docs.kalshi.com/websockets/pyth-value) · [Kalshi fee schedule](https://kalshi.com/fee-schedule)
