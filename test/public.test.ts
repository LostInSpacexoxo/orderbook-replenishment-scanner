import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import nock from "nock";
import { instruments } from "../src/markets.js";
import { openFeed } from "../src/public.js";
import { scan, watch } from "../src/scanner.js";
import { metadata } from "./fixtures.js";
nock.disableNetConnect();
afterEach(() => {
  nock.cleanAll();
});
const b = { bids: [["100", "2"]], asks: [["101", "3"]] };
const at = 1700000000000;
const t = { id: 1, price: "100", size: "2", time: at, side: "sell" };
const levels = { b: b.bids, a: b.asks };
const responses: Record<string, [string, unknown, string, unknown]> = {
  gateio: [
    "spot/order_book",
    b,
    "spot/trades",
    [{ ...t, amount: 2, create_time_ms: String(at) }],
  ],
  kucoin: [
    "level2_100",
    { code: "200000", data: b },
    "market/histories",
    { code: "200000", data: [{ ...t, sequence: "1", time: at * 1e6 }] },
  ],
  coinbase: [
    "product_book",
    { pricebook: { bids: [t], asks: [{ price: 101, size: 3 }] } },
    "BTC-USD/ticker",
    {
      trades: [
        { ...t, side: "BUY", trade_id: "1", time: new Date(at).toISOString() },
      ],
    },
  ],
  kraken: [
    "Depth",
    { error: [], result: { XBTUSDT: b } },
    "Trades",
    {
      error: [],
      result: {
        last: "1",
        XBTUSDT: [["100", "2", at / 1000, "s", "l", "", 1]],
      },
    },
  ],
  htx: [
    "market/depth",
    { status: "ok", tick: b },
    "history/trade",
    {
      status: "ok",
      data: [{ data: [{ ...t, direction: "sell", amount: 2, ts: at }] }],
    },
  ],
  binance: [
    "v3/depth",
    b,
    "v3/trades",
    [{ ...t, qty: "2", isBuyerMaker: true }],
  ],
  bybit: [
    "market/orderbook",
    { retCode: 0, result: levels },
    "market/recent-trade.*limit=60(?:&|$)",
    { retCode: 0, result: { list: [{ ...t, side: "Sell", execId: "1" }] } },
  ],
  okx: [
    "market/books",
    { code: "0", msg: "", data: [b] },
    "market/trades",
    {
      code: "0",
      msg: "",
      data: [{ tradeId: 1, px: 100, sz: 2, ts: at, side: "sell" }],
    },
  ],
  bitget: [
    "market/orderbook",
    { code: "00000", data: levels },
    "market/fills",
    { code: "00000", data: [{ ...t, ts: at, execId: 1 }] },
  ],
};
for (const instrument of instruments("BTC/USDT")) {
  const { exchange } = instrument;
  test(
    exchange + " SDK keyless public book and aggressor normalization",
    async () => {
      const mock = nock(/^https:\/\//, {
        badheaders: [
          "authorization",
          "x-mbx-apikey",
          "kc-api-key",
          "ok-access-key",
          "api-key",
          "key",
          "access-key",
          "x-bapi-api-key",
        ],
      });
      if (exchange === "hyperliquid") {
        const replies = {
          ...metadata,
          l2Book: { levels: [[{ px: 100, sz: 2 }], [{ px: 101, sz: 3 }]] },
          recentTrades: [{ tid: 1, time: at, side: "A", px: 100, sz: 2 }],
        };
        for (const [type, body] of Object.entries(replies))
          mock
            .post(
              "/info",
              (p) => p.type === type && (type in metadata || p.coin === "BTC"),
            )
            .reply(200, body as object);
      } else {
        const [path, book, path2, trades] = responses[exchange]!;
        mock
          .get(new RegExp(path))
          .reply(200, book as object)
          .get(new RegExp(path2))
          .reply(200, trades as object);
      }
      const feed = await openFeed(instrument);
      assert.deepEqual(await feed.book(), {
        bids: [[100, 2]],
        asks: [[101, 3]],
      });
      assert.deepEqual(await feed.trades(), [
        { id: "1", at, side: "sell", size: 2, price: 100 },
      ]);
      mock.done();
    },
  );
}
test("market mapping and selection", () => {
  assert.equal(instruments("BTC/USDT", undefined, "both").length, 19);
  assert.deepEqual(
    instruments("btc/usdt", ["kraken", "kucoin", "okx"], "perp").map(
      (i) => i.native,
    ),
    ["PF_XBTUSD", "XBTUSDTM", "BTC-USDT-SWAP"],
  );
  assert.throws(() => instruments("BTC/USDT", ["coinbase"], "perp"));
  assert.throws(() => instruments("BTC/EUR"));
});
test("partial failures stay isolated and watch streams finite windows", async () => {
  const options = {
    symbol: "BTC/USDT",
    exchanges: ["binance", "bybit"] as const,
    iterations: 2,
    samples: 2,
    intervalMs: 3,
  };
  let count = 0;
  nock(/^https:\/\//)
    .get(/v3\/depth/)
    .times(4)
    .reply(200, b)
    .get(/v3\/trades/)
    .twice()
    .reply(200, [])
    .get(/market\/orderbook/)
    .twice()
    .reply(503, { message: "private details" });
  for await (const r of watch(options)) {
    count++;
    assert.equal(r.results.length, 1);
    assert.equal(r.errors[0]?.exchange, "bybit");
    assert.doesNotMatch(JSON.stringify(r), /private details/);
  }
  assert.equal(count, 2);
  await assert.rejects(scan({ ...options, signal: AbortSignal.abort() }));
});
const contracts = {
  gateio: [
    ["contracts/BTC_USDT", { quanto_multiplier: "0.01" }],
    ["usdt/order_book", { bids: [{ p: 100, s: 2 }], asks: [{ p: 101, s: 3 }] }],
    ["usdt/trades", [{ ...t, size: -2, create_time_ms: at }]],
  ],
  kucoin: [
    ["contracts/XBTUSDTM", { code: "200000", data: { multiplier: 0.01 } }],
    ["depth100", { code: "200000", data: b }],
    [
      "trade/history",
      { code: "200000", data: [{ ...t, tradeId: "1", ts: at * 1e6 }] },
    ],
  ],
  okx: [
    [
      "public/instruments",
      { code: "0", msg: "", data: [{ ctValCcy: "BTC", ctVal: ".01" }] },
    ],
    ["market/books", responses.okx![1]],
    ["market/trades", responses.okx![3]],
  ],
  htx: [
    [
      "swap_contract_info",
      {
        status: "ok",
        data: [{ contract_code: "BTC-USDT", contract_size: 0.01 }],
      },
    ],
    ["market/depth", responses.htx![1]],
    ["history/trade", responses.htx![3]],
  ],
} as const;
for (const venue of ["gateio", "kucoin", "okx", "htx"] as const) {
  test(venue + " contract quantities become base units", async () => {
    const mock = nock(/^https:\/\//);
    for (const [path, response] of contracts[venue])
      mock.get(new RegExp(path)).reply(200, response as object);
    const feed = await openFeed(instruments("BTC/USDT", [venue], "perp")[0]!);
    assert.deepEqual((await feed.book()).bids, [[100, 0.02]]);
    assert.deepEqual((await feed.trades())[0], {
      id: "1",
      at,
      side: "sell",
      price: 100,
      size: 0.02,
    });
    mock.done();
  });
}
test("Hyperliquid spot resolves wrapped BTC from metadata for both endpoints", async () => {
  const mock = nock(/^https:\/\//);
  for (const [type, body] of Object.entries(metadata)) {
    mock
      .post("/info", (p) => p.type === type)
      .times(type === "spotMeta" ? 2 : 1)
      .reply(200, body as object);
  }
  mock
    .post("/info", { type: "l2Book", coin: "@1" })
    .reply(200, { levels: [[{ px: 100, sz: 2 }], [{ px: 101, sz: 3 }]] });
  mock
    .post("/info", { type: "recentTrades", coin: "@1" })
    .reply(200, [{ tid: 1, time: at, px: 101, sz: 3, side: "B" }]);
  const feed = await openFeed(
    instruments("BTC/USDT", ["hyperliquid"], "spot")[0]!,
  );
  assert.deepEqual((await feed.book()).asks, [[101, 3]]);
  assert.equal((await feed.trades())[0]!.side, "buy");
  mock.done();
});
const linear = {
  binance: ["fapi/v1/depth", b, "fapi/v1/trades", responses.binance![3]],
  bybit: [
    "orderbook.*category=linear",
    responses.bybit![1],
    "recent-trade.*category=linear",
    responses.bybit![3],
  ],
  bitget: [
    "orderbook.*category=USDT-FUTURES",
    responses.bitget![1],
    "fills.*category=USDT-FUTURES",
    responses.bitget![3],
  ],
  kraken: [
    "v3/orderbook",
    { result: "success", orderBook: b },
    "v3/history",
    {
      result: "success",
      history: [{ ...t, time: new Date(at).toISOString(), uid: "1" }],
    },
  ],
} as const;
for (const venue of ["binance", "bybit", "bitget", "kraken"] as const) {
  test(venue + " linear perpetual feed", async () => {
    const [book, levels, trades, prints] = linear[venue];
    const mock = nock(/^https:\/\//)
      .get(new RegExp(book))
      .reply(200, levels as object)
      .get(new RegExp(trades))
      .reply(200, prints as object);
    const feed = await openFeed(instruments("BTC/USDT", [venue], "perp")[0]!);
    assert.deepEqual((await feed.book()).bids, [[100, 2]]);
    assert.deepEqual((await feed.trades())[0], {
      at,
      id: "1",
      price: 100,
      size: 2,
      side: "sell",
    });
    mock.done();
  });
}
