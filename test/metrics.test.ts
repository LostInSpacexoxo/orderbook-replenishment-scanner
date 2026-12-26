import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze, rank } from "../src/metrics.js";
import type { Snapshot, Trade } from "../src/metrics.js";

const book = (at: number, bid: number, ask = 10): Snapshot => ({
  at,
  bids: [
    [100, bid],
    [99, 20],
  ],
  asks: [
    [101, ask],
    [102, 20],
  ],
});
const sell: Trade = { at: 500, price: 100, size: 5, side: "sell", id: "a" };
const buy: Trade = { ...sell, price: 101, size: 2, side: "buy", id: "b" };
const books = [book(0, 10), book(1000, 4, 7), book(2000, 7, 10)];
test("caps loss at same-price prints and later growth at confirmed loss", () => {
  const r = analyze(books, [sell, buy, sell]);
  assert.equal(r.bid.consumed, 5);
  assert.equal(r.bid.refilled, 3);
  assert.equal(r.bid.ratio, 0.6);
  assert.equal(r.bid.latencyMs, 1000);
  assert.equal(r.bid.usdPerSec, 150);
  assert.equal(r.ask.consumed, 2);
  assert.equal(r.ask.ratio, 1);
  assert.equal(r.ask.usdPerSec, 101);
  assert.equal(r.levels.length, 2);
  assert.ok(r.score! > r.bid.score! && r.score! < r.ask.score!);
});
test("unmatched cancellations, stale and future prints, threshold and wrong side", () => {
  for (const t of [
    { ...sell, at: 0 },
    { ...sell, at: 2001 },
    { ...sell, price: 99 },
    { ...buy, price: 100 },
  ]) {
    const r = analyze(books, [t]);
    assert.equal(r.bid.ratio, null);
    assert.equal(r.score, null);
  }
  assert.equal(analyze(books, [sell], 10, 501).levels.length, 0);
  assert.equal(
    analyze(books, [{ ...sell, at: 1000 }], 10, 500).bid.consumed,
    5,
  );
});
test("partial FIFO refills use size-weighted latency and cannot be double-counted", () => {
  const r = analyze(
    [10, 8, 5, 9, 10, 12].map((n, i) => book(i * 1000, n)),
    [sell, { ...sell, id: "z", at: 1100 }],
  );
  assert.equal(r.bid.refilled, 5);
  assert.equal(r.bid.latencyMs, 1600);
  assert.equal(r.bid.events, 2);
});
test("detects an exhausted price and ignores levels outside band or truncated by depth", () => {
  const missing = { ...book(1000, 1), bids: [[99, 5]] } satisfies Snapshot;
  assert.equal(
    analyze([books[0]!, missing, books[2]!], [sell]).bid.refilled,
    5,
  );
  const deeper = { ...sell, price: 99 };
  const shallow: Snapshot = { ...book(1000, 5), bids: [[100, 5]] };
  assert.equal(
    analyze([books[0]!, shallow, books[2]!], [deeper], 100).levels.length,
    0,
  );
  const lost = book(1000, 5);
  lost.bids[1] = [99, 15];
  assert.equal(
    analyze([books[0]!, lost, books[2]!], [deeper], 99).levels.length,
    0,
  );
  assert.equal(
    analyze([books[0]!, lost, books[2]!], [deeper], 100).bid.consumed,
    5,
  );
});
test("rank favors fast complete reloads, leaves no evidence unranked", () => {
  const fast = analyze(books, [buy]);
  const slow = analyze([...books.slice(0, 2), book(4000, 10)], [buy]);
  const zero = analyze(books.slice(0, 2), [buy]);
  assert.equal(zero.score, 0);
  assert.equal(zero.ask.latencyMs, null);
  const empty = analyze(books, []);
  assert.deepEqual(
    rank([empty, slow, zero, fast]).map((r) => [r.rank, r.score]),
    [
      [1, fast.score],
      [2, slow.score],
      [3, 0],
      [null, null],
    ],
  );
});
test("reject invalid measurements", () => {
  for (const input of [
    [],
    [book(0, 1), book(0, 1)],
    [book(0, 1), book(1, -1)],
    [book(0, 1), book(1, NaN)],
    [book(0, 1), { ...book(1, 1), asks: [] }],
  ]) {
    assert.throws(() => analyze(input, []));
  }
  assert.throws(() => analyze(books, [{ ...sell, at: NaN }]));
  assert.throws(() => analyze(books, [], 0));
});
test("fractional band boundary, multiple prints and repeated cycles at one price", () => {
  const series = [5, 2, 5, 3, 5].map((size, i) => {
    const b = book(i * 1000, 10);
    b.bids[1] = [99.95, size];
    return b;
  });
  const trades = [
    { ...sell, price: 99.95, size: 1 },
    { ...sell, id: "b", price: 99.95, size: 3 },
    { ...sell, id: "c", price: 99.95, size: 2, at: 3000 },
  ];
  const r = analyze(series, trades.reverse(), 5);
  assert.equal(r.levels.length, 1);
  assert.equal(r.levels[0]!.events, 2);
  assert.equal(r.bid.refilled, 5);
  assert.equal(r.bid.score, 50);
  assert.equal(r.bid.usdPerSec, (99.95 * 5) / 4);
  assert.equal(analyze(series, trades, 4.99).levels.length, 0);
});
test("unobserved depth breaks the chain of credit after a matched sweep", () => {
  const first = book(0, 5),
    second = book(1000, 5);
  second.bids[1] = [99, 15];
  const truncated = book(2000, 5);
  truncated.bids.pop();
  const r = analyze(
    [first, second, truncated, book(3000, 5)],
    [{ ...sell, price: 99 }],
    100,
  );
  assert.equal(r.bid.consumed, 5);
  assert.equal(r.bid.refilled, 0);
});
test("locked, unsorted and duplicate price levels are invalid", () => {
  for (const bids of [
    [[101, 2]],
    [
      [99, 2],
      [100, 2],
    ],
    [
      [100, 2],
      [100, 2],
    ],
  ] as Snapshot["bids"][]) {
    assert.throws(() => analyze([{ ...book(0, 1), bids }, book(1, 1)], []));
  }
});
