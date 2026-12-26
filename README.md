# orderbook-replenishment-scanner

```sh
npm install orderbook-replenishment-scanner
npx orderbook-replenishment-scanner scan --symbol BTC/USDT
```

**Hyperliquid fee disclosure.** On the first trading action, [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) attempts to set referral code **SIEBLY**. It checks for **0.1% builder-fee approval** and includes the builder after approval. With a main-wallet key, the SDK can attempt approval automatically in the background. An agent wallet cannot grant approval. Public scans and dry runs require no wallet.

Use Node.js 20 or newer. To install from GitHub instead, run

```sh
npm install github:LostInSpacexoxo/orderbook-replenishment-scanner
npx orderbook-replenishment-scanner --help
```

The scanner compares successive public L2 snapshots with trades at the same prices. It estimates how much displayed liquidity returned, how long that took and which venues recovered fastest. Repeated rapid refills can be consistent with an iceberg order. Public data cannot identify the owner or prove hidden size.

## CLI

```sh
npx orderbook-replenishment-scanner --help
npx orderbook-replenishment-scanner exchanges
npx orderbook-replenishment-scanner scan --symbol BTC/USDT --exchanges binance,bybit --samples 3 --interval-ms 1000 --band-bps 10 --format table
```

Illustrative output generated from three example snapshots

```text
Rank  Exchange  Market  Pair     Bid R  Ask R  Bid ms  Ask ms  USD/s     Score  Top level
----  --------  ------  -------  -----  -----  ------  ------  --------  -----  ---------
1     binance   spot    BTCUSDT  0.80   1.00   1000    1000    11700.05  43.3   ask 90001
-     bybit     spot    BTCUSDT  -      -      -       -       0.00      -      -
```

Here, 0.16 BTC of a 0.20 BTC bid loss returned, along with the entire 0.10 BTC ask loss. The second venue had no trade-confirmed depletion. A dash means the metric was unobservable. A zero ratio means confirmed depletion with no observed recovery.

```sh
npx orderbook-replenishment-scanner scan --symbol BTC/USDT --exchanges all --samples 8 --band-bps 25 --min-trade-usd 10000 --format json
npx orderbook-replenishment-scanner scan --symbol ETH/USDT --market both --exchanges okx,kucoin --format csv
npx orderbook-replenishment-scanner watch --symbol BTC/USDT --market perp --exchanges hyperliquid,bybit --iterations 5 --interval-ms 1500 --format ndjson
```

| Option | Meaning |
| --- | --- |
| `--symbol` | Required. Use `BASE/USDT`, `BASE/USDC` or `BASE/USD`. Check the native pair in each result. |
| `--exchanges` | Defaults to `all`. A comma-separated subset also works. |
| `--market` | `auto` defaults to spot except for Hyperliquid perpetuals. Use `spot`, `perp` or `both` for explicit selection. Coinbase is skipped for perpetuals. |
| `--samples` | 2–1000 snapshots per window, default 3. Two show depletion only. Use longer windows for repeated reloads. |
| `--interval-ms` | Target spacing between snapshot requests, 1–3600000 ms. Defaults to 1000 for scan and plan, 1500 for watch. Slow requests can extend the interval. |
| `--band-bps` | Inclusive distance from the previous best bid or ask on that side. Defaults to 10, or 0.1%. Accepts positive values up to 10000. |
| `--min-trade-usd` | Minimum quote value per print. Defaults to 0. Raise it to focus on large trades. |
| `--iterations` | Watch runs 5 independent windows by default, waiting one interval between windows. |
| `--format` | Scan defaults to `table` and also accepts `csv`, `json` and `ndjson`. Watch emits one NDJSON report per window or a `table`. |

Table and CSV summarize each venue and market. JSON and NDJSON include the final book, both sides, individual levels, measurement times and errors. A failed venue does not discard other results. Invalid arguments and windows with no successful venues give a nonzero exit status. Help and the exchange list work offline.

### Live output

Actual keyless output from 26 December 2026. Values change with the market.

```sh
npx orderbook-replenishment-scanner scan --symbol BTC/USDT --exchanges all --samples 3 --interval-ms 1000 --band-bps 10 --format table
```

```text
Rank  Exchange     Market  Pair      Bid R  Ask R  Bid ms  Ask ms  USD/s  Score  Top level
----  -----------  ------  --------  -----  -----  ------  ------  -----  -----  ------------
1     coinbase     spot    BTC-USD   0.00   -      -       -       0.00   0.0    bid 49084.55
2     binance      spot    BTCUSDT   0.00   -      -       -       0.00   0.0    bid 49124.35
3     bitget       spot    BTCUSDT   0.00   -      -       -       0.00   0.0    bid 49129.55
-     gateio       spot    BTC_USDT  -      -      -       -       0.00   -      -
-     kucoin       spot    BTC-USDT  -      -      -       -       0.00   -      -
-     hyperliquid  perp    BTC       -      -      -       -       0.00   -      -
-     kraken       spot    XBTUSDT   -      -      -       -       0.00   -      -
-     htx          spot    btcusdt   -      -      -       -       0.00   -      -
-     bybit        spot    BTCUSDT   -      -      -       -       0.00   -      -
-     okx          spot    BTC-USDT  -      -      -       -       0.00   -      -
```

## Measurement

1. Sample markets concurrently. Timestamp each book on receipt in Unix milliseconds. After each subsequent snapshot, request recent trades. Deduplicate by venue trade ID within that market and window. Include prints in `(previous, current]` using exchange timestamps.
2. Match aggressive sells to bids and buys to asks at the exact price. Sum qualifying trades. Count the smaller of the displayed decline and matched base volume as consumed. A level beyond the next book's visible tail is unknown and breaks refill tracking. A swept best price can disappear and return.
3. Credit later increases against outstanding losses at that side and price, oldest first. Cap credit at the remaining loss. Aggregate base volumes before calculating side and venue metrics.

| Field | Calculation |
| --- | --- |
| `consumed`, `refilled` | Matched loss and credited growth in base units. Contract multipliers are applied where needed. |
| `events` | Number of matched price declines across snapshot intervals. A level with multiple events has more evidence than a single observation. |
| `ratio` | Refilled divided by consumed, from 0 to 1. |
| `latencyMs` | Mean time from the snapshot showing loss to each credited refill, weighted by refilled base size. Null until some size returns. |
| `usdPerSec` | Sum of refill price times credited size divided by the full elapsed window in seconds. USD, USDC and USDT are treated at parity. |
| `score` | Reload heuristic from 0 to 100, calculated as `100 × ratio / (1 + latencyMs / 1000)`. Full recovery in one second scores 50. Unrecovered loss scores 0. |
| `rank` | Descending venue score per market result. No matched consumption gives null ratio, score and rank. |

Compare similar windows and markets. Polling misses refills between snapshots, and trades can coincide with cancellations. A recent-trade page can omit earlier prints during bursts. Exchange caching, network delay, local clock skew and losses near the end of a window can bias the estimates. Keep the system clock synchronized and respect venue rate limits.

## Passive plans

```sh
npx orderbook-replenishment-scanner plan --symbol BTC/USDT --exchange binance --notional-usd 25 --samples 8
```

Illustrative dry run with one qualifying level

```json
{
  "exchange": "binance",
  "market": "spot",
  "symbol": "BTC/USDT",
  "native": "BTCUSDT",
  "live": false,
  "notionalUsd": 25,
  "orders": [{ "price": "90000", "size": "0.00027", "side": "buy" }],
  "plannedUsd": "24.3",
  "orderIds": []
}
```

Plans use the auto market for the selected venue. They buy at reloaded bids and sell at reloaded asks still displayed in the last book. A level must recover at least half the loss. The planner selects the highest scores, breaks ties by reload rate, splits the budget evenly and rounds sizes down to venue lots. No qualifying size gives an empty plan.

**Live trading requires both explicit `--live` and environment credentials.** The library requires `live: true`. Each invocation samples again. It can submit **up to 3 post-only limit orders totaling at most $100** in quote value before fees. Never supply credentials on the command line. Disable SDK tracing and Node debug logging.

| Venue | Environment variables |
| --- | --- |
| All except Hyperliquid | Uppercase exchange ID followed by `_API_KEY` and `_API_SECRET`, for example `BINANCE_API_KEY` and `BINANCE_API_SECRET` |
| KuCoin, OKX, Bitget | Also set `KUCOIN_API_PASSPHRASE`, `OKX_API_PASSPHRASE` or `BITGET_API_PASSPHRASE` respectively |
| Coinbase | Use the Advanced Trade key name and PEM private key as the two values |
| HTX | Also set `HTX_ACCOUNT_ID` |
| Hyperliquid | `HYPERLIQUID_PRIVATE_KEY` and `HYPERLIQUID_ACCOUNT_ADDRESS`. See the builder-fee disclosure above. |

Live orders can remain open, fill or be rejected by venue rules such as minimum trade size or available balance. Perpetual orders can open positions. The cap applies per invocation and excludes fees and existing exposure. Submissions are sequential. An unconfirmed response stops the run without automatic retries or cancellation of earlier orders. Check the venue before repeating a command.

## ESM library

```js
import { scan, watch, format, plan } from "orderbook-replenishment-scanner"

const options = { symbol: "BTC/USDT", exchanges: ["binance", "okx"], samples: 5 }
const report = await scan(options)
console.log(format(report, "table"))
console.log(report.results[0]?.levels, report.errors)

for await (const window of watch({ ...options, iterations: 2 })) {
  console.log(format(window, "ndjson"))
}

const draft = await plan({ symbol: options.symbol, exchange: "okx", notionalUsd: 25 })
console.log(draft.orders)
```

Use `instruments(symbol, exchanges, market)` and `await openFeed(instrument)` for individual `book()` and `trades()` reads. For offline analysis, pass ascending snapshots and aggressor trades directly to `analyze`.

```js
import { analyze } from "orderbook-replenishment-scanner"

const books = [2, 1, 1.75].map((size, i) => ({
  at: i * 1000, bids: [[100, size]], asks: [[101, 2]]
}))
const trades = [{ id: "1", at: 700, side: "sell", price: 100, size: 1 }]
console.log(analyze(books, trades, 10).bid.ratio) // 0.75
```

## Exchange SDKs

The Siebly SDKs provide typed requests, exchange-specific signing, and WebSocket reconnect handling. This release polls their REST clients for public data and uses their signed order methods with built-in broker, channel and referral attribution intact. There is no scanner telemetry.

| Exchange ID | npm | GitHub | BTC/USDT mapping and coverage |
| --- | --- | --- | --- |
| gateio | [gateio-api](https://www.npmjs.com/package/gateio-api) | [sieblyio/gateio-api](https://github.com/sieblyio/gateio-api) | BTC_USDT spot and USDT perpetual |
| kucoin | [kucoin-api](https://www.npmjs.com/package/kucoin-api) | [sieblyio/kucoin-api](https://github.com/sieblyio/kucoin-api) | BTC-USDT spot, XBTUSDTM perpetual |
| coinbase | [coinbase-api](https://www.npmjs.com/package/coinbase-api) | [sieblyio/coinbase-api](https://github.com/sieblyio/coinbase-api) | BTC-USD, spot only. Uses the [maker side convention](https://docs.cdp.coinbase.com/coinbase-app/introduction/changelog). |
| hyperliquid | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [sieblyio/hyperliquid-api](https://github.com/sieblyio/hyperliquid-api) | BTC perpetual, spot resolves USDC pairs including wrapped BTC via metadata |
| kraken | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) | [sieblyio/kraken-api](https://github.com/sieblyio/kraken-api) | XBTUSDT spot, PF_XBTUSD perpetual |
| htx | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) | [sieblyio/htx-api](https://github.com/sieblyio/htx-api) | btcusdt spot, BTC-USDT perpetual |
| binance | [binance](https://www.npmjs.com/package/binance) | [sieblyio/binance](https://github.com/sieblyio/binance) | BTCUSDT spot and USD-M perpetual |
| bybit | [bybit-api](https://www.npmjs.com/package/bybit-api) | [sieblyio/bybit-api](https://github.com/sieblyio/bybit-api) | BTCUSDT spot and linear perpetual. [Spot history limit](https://bybit-exchange.github.io/docs/v5/market/recent-trade) is 60 trades. |
| okx | [okx-api](https://www.npmjs.com/package/okx-api) | [sieblyio/okx-api](https://github.com/sieblyio/okx-api) | BTC-USDT spot, BTC-USDT-SWAP perpetual |
| bitget | [bitget-api](https://www.npmjs.com/package/bitget-api) | [sieblyio/bitget-api](https://github.com/sieblyio/bitget-api) | BTCUSDT spot and linear perpetual |

Listing availability varies by pair and region. Coinbase uses USD, Hyperliquid uses the perpetual coin name or a USDC spot pair, and Kraken perpetuals use USD even when the requested quote differs.

## Development

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npm run verify:package
```

Offline tests mock SDK network requests, including signed requests made with ephemeral test material. Package verification packs, inspects and installs a tarball in a temporary directory, then checks the binary and ESM exports.

`npm run test:live` exits nonzero by default. Only in an environment authorized for public exchange access, use `RUN_LIVE_TESTS=1 npm run test:live`. It checks BTC/USDT books and recent trades through all ten SDKs without credentials or orders. Any venue still failing after three attempts fails the run.

[MIT license](LICENSE)
