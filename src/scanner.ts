import { setTimeout as delay } from "node:timers/promises";
import { instruments } from "./markets.js";
import type { Exchange, Instrument, Selection } from "./markets.js";
import type { Snapshot, Trade } from "./metrics.js";
import { analyze, rank } from "./metrics.js";
import { openFeed } from "./public.js";

export interface ScanOptions {
  symbol: string;
  exchanges?: readonly Exchange[];
  market?: Selection;
  samples?: number;
  intervalMs?: number;
  bandBps?: number;
  minTradeUsd?: number;
  signal?: AbortSignal;
}

export function integer(n: number, min: number, max: number, name: string) {
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw Error(`Expected ${name} between ${min} and ${max}`);
  return n;
}

function settings(options: ScanOptions) {
  const {
    samples = 3,
    intervalMs = 1000,
    bandBps = 10,
    minTradeUsd = 0,
    signal,
  } = options;
  integer(samples, 2, 1000, "samples");
  integer(intervalMs, 1, 3600000, "interval-ms");
  if (
    !(bandBps > 0 && bandBps <= 10000) ||
    !Number.isFinite(minTradeUsd) ||
    minTradeUsd < 0
  )
    throw Error("Invalid band-bps or min-trade-usd");
  return { samples, intervalMs, bandBps, minTradeUsd, signal };
}

export async function observe(
  instrument: Instrument,
  options: ScanOptions,
  open = openFeed,
) {
  const { samples, intervalMs, bandBps, minTradeUsd, signal } =
    settings(options);
  signal?.throwIfAborted();
  const feed = await open(instrument);
  const books: Snapshot[] = [],
    trades: Trade[] = [];
  for (let i = 0; i < samples; i++) {
    signal?.throwIfAborted();
    const start = Date.now();
    const book = await feed.book();
    books.push({ ...book, at: Date.now() });
    if (i > 0) trades.push(...(await feed.trades()));
    if (i + 1 < samples)
      await delay(Math.max(1, start + intervalMs - Date.now()), undefined, {
        signal,
      });
  }
  return {
    ...instrument,
    ...analyze(books, trades, bandBps, minTradeUsd),
    book: books.at(-1)!,
  };
}

export async function scan(options: ScanOptions, open = openFeed) {
  settings(options);
  const list = instruments(options.symbol, options.exchanges, options.market);
  const settled = await Promise.allSettled(
    list.map((i) => observe(i, options, open)),
  );
  options.signal?.throwIfAborted();
  const results = settled.flatMap((s) =>
    s.status === "fulfilled" ? [s.value] : [],
  );
  const errors = settled.flatMap((s, i) =>
    s.status === "rejected"
      ? [{ ...list[i]!, error: "Market data unavailable" }]
      : [],
  );
  return { results: rank(results), errors };
}
export type ScanReport = Awaited<ReturnType<typeof scan>>;
export async function* watch(
  options: ScanOptions & { iterations?: number },
  open = openFeed,
) {
  const iterations = integer(
    options.iterations ?? 5,
    1,
    1_000_000,
    "iterations",
  );
  for (let i = 0; i < iterations; i++) {
    if (i)
      await delay(options.intervalMs ?? 1500, undefined, {
        signal: options.signal,
      });
    yield await scan(
      { ...options, intervalMs: options.intervalMs ?? 1500 },
      open,
    );
  }
}
