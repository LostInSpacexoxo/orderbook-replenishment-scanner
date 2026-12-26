import { RestClient as Gate } from "gateio-api";
import { SpotClient as Kucoin, FuturesClient as KucoinPerp } from "kucoin-api";
import { CBAdvancedTradeClient as Coinbase } from "coinbase-api";
import { RestClient as Hyperliquid } from "@siebly/hyperliquid-api";
import {
  SpotClient as Kraken,
  DerivativesClient as KrakenPerp,
} from "@siebly/kraken-api";
import { SpotClient as Htx, FuturesClient as HtxPerp } from "@siebly/htx-api";
import { MainClient as Binance, USDMClient as BinancePerp } from "binance";
import { RestClientV5 as Bybit } from "bybit-api";
import { RestClient as Okx } from "okx-api";
import { RestClientV3 as Bitget } from "bitget-api";
import type { Book, Level, Trade } from "./metrics.js";
import { validateBook, validateTrade } from "./metrics.js";
import type { Instrument } from "./markets.js";

export const network = { timeout: 10000, maxRedirects: 0 };
export type Feed = {
  book: () => Promise<Book>;
  trades: () => Promise<Trade[]>;
};
type Numeric = number | string;
type Rows = readonly (readonly Numeric[])[];
function depth({ bids, asks }: { bids: Rows; asks: Rows }, factor = 1): Book {
  const parse = (rows: Rows) =>
    rows.map(([p, q]): Level => [Number(p), Number(q) * factor]);
  return {
    bids: parse(bids).sort((a, b) => b[0] - a[0]),
    asks: parse(asks).sort((a, b) => a[0] - b[0]),
  };
}
function print(
  id: Numeric | undefined,
  at: Numeric,
  price: Numeric,
  size: Numeric,
  side: string,
  factor = 1,
): Trade {
  const direction = side.toLowerCase();
  if (!["buy", "sell", "b", "s", "a"].includes(direction))
    throw Error("Invalid side");
  return {
    id: String(id ?? ""),
    at: Number(at),
    price: Number(price),
    size: Number(size) * factor,
    side: direction === "buy" || direction === "b" ? "buy" : "sell",
  };
}
function milliseconds(ts: number) {
  return ts > 1e16
    ? Math.floor(ts / 1e6)
    : ts > 1e13
      ? Math.floor(ts / 1000)
      : ts;
}
function factor(value: Numeric | undefined) {
  if (!(Number(value) > 0)) throw Error("No contract size");
  return Number(value);
}
async function connect({
  exchange,
  market,
  native: symbol,
  symbol: pair,
}: Instrument): Promise<Feed> {
  const perp = market === "perp",
    limit = 100;
  const [base, quote] = pair.split("/");
  if (perp && quote === "USD" && !["hyperliquid", "kraken"].includes(exchange))
    throw Error("Linear contracts only");
  switch (exchange) {
    case "gateio": {
      const c = new Gate({}, network);
      if (perp) {
        if (quote !== "USDT") throw Error("USDT settlement required");
        const params = { settle: "usdt", contract: symbol } as const;
        const mult = factor(
          (await c.getFuturesContract(params)).quanto_multiplier,
        );
        return {
          book: async () => {
            const b = await c.getFuturesOrderBook({ ...params, limit });
            const rows = (r: typeof b.bids) =>
              r.map((x) => [x.p, Math.abs(x.s)]);
            return depth({ bids: rows(b.bids), asks: rows(b.asks) }, mult);
          },
          trades: async () =>
            (await c.getFuturesTrades({ ...params, limit })).map((t) =>
              print(
                t.id,
                t.create_time_ms ?? t.create_time * 1000,
                t.price,
                Math.abs(t.size),
                t.size > 0 ? "buy" : "sell",
                mult,
              ),
            ),
        };
      }
      const params = { currency_pair: symbol, limit };
      return {
        book: async () => depth(await c.getSpotOrderBook(params)),
        trades: async () =>
          (await c.getSpotTrades(params)).map((t) =>
            print(t.id, t.create_time_ms, t.price, t.amount, t.side),
          ),
      };
    }
    case "kucoin": {
      if (perp) {
        const c = new KucoinPerp({}, network);
        const mult = factor((await c.getSymbol({ symbol })).data.multiplier);
        return {
          book: async () =>
            depth(
              (await c.getPartOrderBookLevel2Depth100({ symbol })).data,
              mult,
            ),
          trades: async () => {
            // The SDK declares a single detail, but history also returns arrays.
            const { data } = await c.getMarketTrades({ symbol });
            const rows: (typeof data)[] = Array.isArray(data) ? data : [data];
            return rows.map((t) =>
              print(
                t.tradeId,
                milliseconds(t.ts),
                t.price,
                t.size,
                t.side,
                mult,
              ),
            );
          },
        };
      }
      const c = new Kucoin({}, network);
      return {
        book: async () =>
          depth((await c.getOrderBookLevel100({ symbol })).data),
        trades: async () =>
          (await c.getTradeHistories({ symbol })).data.map((t) =>
            print(t.sequence, milliseconds(t.time), t.price, t.size, t.side),
          ),
      };
    }
    case "coinbase": {
      const c = new Coinbase({}, network),
        params = { product_id: symbol, limit };
      return {
        book: async () => {
          const b = (await c.getPublicProductBook(params)).pricebook;
          const rows = (r: typeof b.bids) => r.map((x) => [x.price, x.size]);
          return depth({ bids: rows(b.bids), asks: rows(b.asks) });
        },
        trades: async () =>
          (await c.getPublicMarketTrades(params)).trades.map((t) =>
            print(
              t.trade_id,
              Date.parse(t.time),
              t.price,
              t.size,
              t.side === "BUY" ? "sell" : t.side === "SELL" ? "buy" : "unknown",
            ),
          ),
      };
    }
    case "hyperliquid": {
      const c = new Hyperliquid({}, network);
      let coin = symbol;
      if (!perp) {
        const { tokens, universe } = await c.getSpotMetadata();
        const token =
          tokens.find((t) => t.name === base) ??
          tokens.find((t) => t.name === "U" + base);
        const usd = tokens.find((t) => t.name === "USDC");
        const spot = universe.find(
          (u) => u.tokens[0] === token?.index && u.tokens[1] === usd?.index,
        );
        if (!spot) throw Error("No USDC market");
        coin = spot.name;
      }
      return {
        book: async () => {
          const {
            levels: [b, a],
          } = await c.getOrderBook({ coin });
          const rows = (r: typeof b) => r.map((x) => [x.px, x.sz]);
          return depth({ bids: rows(b), asks: rows(a) });
        },
        trades: async () =>
          (await c.getRecentTrades({ coin })).map((t) =>
            print(t.tid, t.time, t.px, t.sz, t.side),
          ),
      };
    }
    case "kraken": {
      if (perp) {
        const c = new KrakenPerp({}, network);
        return {
          book: async () => depth((await c.getOrderbook({ symbol })).orderBook),
          trades: async () =>
            (await c.getTradeHistory({ symbol })).history
              .filter((t) => t.side && t.size)
              .map((t) =>
                print(
                  t.uid ?? t.trade_id,
                  Date.parse(t.time),
                  t.price,
                  t.size!,
                  t.side!,
                ),
              ),
        };
      }
      const c = new Kraken({}, network);
      const params = { pair: symbol, count: limit };
      return {
        book: async () =>
          depth(Object.values((await c.getOrderBook(params)).result)[0]!),
        trades: async () => {
          const data = Object.values(
            (await c.getRecentTrades(params)).result,
          ).find(Array.isArray);
          if (!data) throw Error("Missing trades");
          return data.map(([p, q, ts, side, , , id]) =>
            print(id, ts * 1000, p, q, side),
          );
        },
      };
    }
    case "htx": {
      if (perp) {
        const c = new HtxPerp({}, network),
          params = { contract_code: symbol };
        const mult = factor(
          (await c.getLinearSwapContractInfo(params)).data.find(
            (x) => x.contract_code === symbol,
          )?.contract_size,
        );
        return {
          book: async () =>
            depth(
              (await c.getLinearSwapMarketDepth({ ...params, type: "step0" }))
                .tick,
              mult,
            ),
          trades: async () =>
            (
              await c.getLinearSwapTradeHistory({ ...params, size: limit })
            ).data.flatMap((g) =>
              g.data.map((t) =>
                print(t.id, t.ts, t.price, t.amount, t.direction, mult),
              ),
            ),
        };
      }
      const c = new Htx({}, network);
      return {
        book: async () =>
          depth((await c.getMarketDepth({ symbol, type: "step0" })).tick),
        trades: async () =>
          (await c.getHistoryTrades({ symbol, size: limit })).data.flatMap(
            (g) =>
              g.data.map((t) =>
                print(
                  t["trade-id"] ?? t.id,
                  t.ts,
                  t.price,
                  t.amount,
                  t.direction,
                ),
              ),
          ),
      };
    }
    case "binance": {
      const c = perp ? new BinancePerp({}, network) : new Binance({}, network);
      return {
        book: async () => depth(await c.getOrderBook({ symbol, limit })),
        trades: async () =>
          (await c.getRecentTrades({ symbol, limit: 500 })).map((t) =>
            print(
              t.id,
              t.time,
              t.price,
              t.qty,
              t.isBuyerMaker ? "sell" : "buy",
            ),
          ),
      };
    }
    case "bybit": {
      const c = new Bybit({}, network),
        params = { category: perp ? "linear" : "spot", symbol, limit } as const;
      return {
        book: async () => {
          const { result } = await c.getOrderbook(params);
          return depth({ bids: result.b, asks: result.a });
        },
        trades: async () =>
          (
            await c.getPublicTradingHistory({
              ...params,
              limit: perp ? limit : 60,
            })
          ).result.list.map((t) =>
            print(t.execId, t.time, t.price, t.size, t.side),
          ),
      };
    }
    case "okx": {
      const c = new Okx({}, network),
        instId = symbol;
      let mult = 1;
      if (perp) {
        const info = (await c.getInstruments({ instId, instType: "SWAP" }))[0];
        if (info?.ctValCcy !== base) throw Error("Expected linear contract");
        mult = factor(info?.ctVal);
      }
      return {
        book: async () =>
          depth((await c.getOrderBook({ instId, sz: "100" }))[0]!, mult),
        trades: async () =>
          (await c.getTrades({ instId, limit })).map((t) =>
            print(t.tradeId, t.ts, t.px, t.sz, t.side, mult),
          ),
      };
    }
    case "bitget": {
      const c = new Bitget({}, network),
        params = {
          symbol,
          category: !perp
            ? "SPOT"
            : quote === "USDC"
              ? "USDC-FUTURES"
              : "USDT-FUTURES",
          limit: "100",
        } as const;
      return {
        book: async () => {
          const { data } = await c.getOrderBook(params);
          return depth({ bids: data.b, asks: data.a });
        },
        trades: async () =>
          (await c.getFills(params)).data.map((t) =>
            print(t.execId, t.ts, t.price, t.size, t.side),
          ),
      };
    }
  }
}

export async function openFeed(instrument: Instrument): Promise<Feed> {
  const source = await connect(instrument);
  return {
    async book() {
      const book = await source.book();
      validateBook(book);
      return book;
    },
    async trades() {
      const trades = await source.trades();
      trades.forEach(validateTrade);
      return trades;
    },
  };
}
