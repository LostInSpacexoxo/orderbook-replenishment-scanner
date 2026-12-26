import { test } from "node:test";
import assert from "node:assert/strict";
import { Decimal } from "decimal.js";
import { buildOrders, plan } from "../src/planner.js";
import { analyze } from "../src/metrics.js";
import type { Snapshot } from "../src/metrics.js";
import nock from "nock";
nock.disableNetConnect();
const book: Snapshot = {
  at: 1,
  bids: [
    [100, 2],
    [99, 2],
  ],
  asks: [
    [101, 2],
    [102, 2],
  ],
};
const levels = [100, 99, 101, 102].map((price, i) => ({
  price,
  side: price > 100 ? ("ask" as const) : ("bid" as const),
  events: 1,
  consumed: 1,
  refilled: 1,
  latencyMs: 1,
  ratio: 1,
  score: 99 - i,
  usdPerSec: 100,
}));
test("exact aggregate cap and three best displayed passive levels", () => {
  const { orders, plannedUsd } = buildOrders({ book, levels }, 100, ".000001");
  assert.equal(orders.length, 3);
  assert.deepEqual(
    orders.map((o) => o.side),
    ["buy", "buy", "sell"],
  );
  const total = orders.reduce(
    (sum, o) => sum.plus(new Decimal(o.size).mul(o.price)),
    new Decimal(0),
  );
  assert.ok(total.lte(100) && total.eq(plannedUsd));
  assert.equal(orders[0]!.size, "0.333333");
});
test("skip missing, underfilled and below-lot levels", () => {
  const partial = levels.map((l) => ({ ...l, ratio: 0.49 }));
  for (const list of [
    partial,
    [{ ...levels[0]!, price: 90 }],
    analyze(
      [
        { ...book, at: 1 },
        { ...book, at: 2 },
      ],
      [],
    ).levels,
  ]) {
    assert.equal(
      buildOrders({ book, levels: list }, 20, ".0001").orders.length,
      0,
    );
  }
  assert.equal(buildOrders({ book, levels }, 0.001, "1").orders.length, 0);
  assert.throws(() => buildOrders({ book, levels }, 100, "0"));
});
test("reject unsafe plan requests before accessing SDKs", async () => {
  const input = {
    exchange: "binance" as const,
    symbol: "BTC/USDT",
    notionalUsd: 10,
  };
  for (const notionalUsd of [0, -1, 100.001, Infinity, NaN])
    await assert.rejects(plan({ ...input, notionalUsd }), /Notional/);
  await assert.rejects(
    plan({ ...input, live: "false" as unknown as boolean }),
    /boolean/,
  );
  delete process.env.BINANCE_API_KEY;
  await assert.rejects(plan({ ...input, live: true }), /Missing|tracing/);
});
test("dry by default and no order on flat books", async () => {
  nock(/^https:\/\//)
    .get(/v3\/depth/)
    .times(3)
    .reply(200, book)
    .get(/v3\/trades/)
    .times(2)
    .reply(200, []);
  const result = await plan({
    exchange: "binance",
    symbol: "BTC/USDT",
    notionalUsd: 25,
    intervalMs: 3,
  });
  assert.equal(result.live, false);
  assert.deepEqual(result.orders, []);
});
test("live requires explicit opt-in even with keys, and uses lot-rounded SDK size", async () => {
  const { randomBytes } = await import("node:crypto");
  process.env.BINANCE_API_KEY = randomBytes(32).toString("hex");
  process.env.BINANCE_API_SECRET = randomBytes(32).toString("hex");
  const mock = nock(/^https:\/\//);
  let sent = 0;
  for (const live of [false, true]) {
    let time = 0;
    mock
      .get(/v3\/depth/)
      .reply(200, book)
      .get(/v3\/depth/)
      .reply(200, () => {
        time = Date.now();
        return {
          ...book,
          bids: [
            [100, 1],
            [99, 2],
          ],
        };
      })
      .get(/v3\/trades/)
      .reply(200, () => [
        { id: 1, isBuyerMaker: true, qty: "1", time, price: "100" },
      ])
      .get(/v3\/depth/)
      .reply(200, book)
      .get(/v3\/trades/)
      .reply(200, [])
      .get(/exchangeInfo/)
      .reply(200, {
        symbols: [{ filters: [{ filterType: "LOT_SIZE", stepSize: ".01" }] }],
      });
    if (live)
      mock.post(/v3\/order/).reply(200, () => {
        sent++;
        return { orderId: 123 };
      });
    const result = await plan({
      live,
      exchange: "binance",
      symbol: "BTC/USDT",
      notionalUsd: 25.5,
      intervalMs: 10,
    });
    assert.equal(result.plannedUsd, "25");
    assert.deepEqual(result.orderIds, live ? ["123"] : []);
    assert.equal(sent, live ? 1 : 0);
  }
  mock.done();
  delete process.env.BINANCE_API_KEY;
  delete process.env.BINANCE_API_SECRET;
});
test("live stops on unconfirmed transmission and suppresses raw SDK details", async () => {
  const { randomBytes } = await import("node:crypto");
  process.env.BINANCE_API_KEY = randomBytes(32).toString("hex");
  process.env.BINANCE_API_SECRET = randomBytes(32).toString("hex");
  let time = 0,
    sent = 0;
  const mock = nock(/^https:\/\//);
  mock
    .get(/v3\/depth/)
    .reply(200, book)
    .get(/v3\/depth/)
    .reply(200, () => {
      time = Date.now();
      return {
        bids: [
          [100, 1],
          [99, 1],
        ],
        asks: [
          [101, 1],
          [102, 1],
        ],
      };
    })
    .get(/v3\/trades/)
    .reply(200, () =>
      [100, 99, 101, 102].map((price) => ({
        id: price,
        isBuyerMaker: price <= 100,
        qty: "1",
        time,
        price,
      })),
    )
    .get(/v3\/depth/)
    .reply(200, book)
    .get(/v3\/trades/)
    .reply(200, [])
    .get(/exchangeInfo/)
    .reply(200, {
      symbols: [{ filters: [{ filterType: "LOT_SIZE", stepSize: ".01" }] }],
    })
    .post(/v3\/order/)
    .reply(200, () => {
      sent++;
      return { orderId: 123 };
    })
    .post(/v3\/order/)
    .reply(503, () => {
      sent++;
      return { message: "upstream detail" };
    });
  await assert.rejects(
    plan({
      live: true,
      exchange: "binance",
      symbol: "BTC/USDT",
      notionalUsd: 100,
      intervalMs: 10,
      bandBps: 100,
    }),
    (err) =>
      err instanceof Error &&
      err.message.includes("after 1 acknowledgement") &&
      !err.message.includes("upstream"),
  );
  assert.equal(sent, 2);
  mock.done();
  delete process.env.BINANCE_API_KEY;
  delete process.env.BINANCE_API_SECRET;
});
