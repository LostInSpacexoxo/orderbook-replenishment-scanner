export type Level = [price: number, size: number];
export type Book = { bids: Level[]; asks: Level[] };
export type Snapshot = Book & { at: number };
export type Trade = {
  at: number;
  side: "buy" | "sell";
  price: number;
  size: number;
  id: string;
};
export type Side = "bid" | "ask";
type Totals = {
  consumed: number;
  refilled: number;
  wait: number;
  quote: number;
  events: number;
};
type Tracker = {
  price: number;
  side: Side;
  pending: { at: number; size: number }[];
  totals: Totals;
};
const blank = (): Totals => ({
  consumed: 0,
  refilled: 0,
  wait: 0,
  quote: 0,
  events: 0,
});

function summarize(t: Totals, seconds: number) {
  const ratio = t.consumed ? Math.min(1, t.refilled / t.consumed) : null;
  const latencyMs = t.refilled ? t.wait / t.refilled : null;
  return {
    consumed: t.consumed,
    refilled: t.refilled,
    events: t.events,
    ratio,
    latencyMs,
    usdPerSec: t.quote / seconds,
    score:
      ratio === null ? null : (100 * ratio) / (1 + (latencyMs ?? 0) / 1000),
  };
}

export function validateBook(book: Book) {
  for (const levels of [book.bids, book.asks]) {
    if (
      !levels.length ||
      levels.some(
        ([p, q]) =>
          !(
            Number.isFinite(p) &&
            Number.isFinite(q) &&
            p > 0 &&
            q > 0 &&
            Number.isFinite(p * q)
          ),
      )
    )
      throw Error("Invalid depth");
  }
  if (book.bids[0]![0] >= book.asks[0]![0]) throw Error("Crossed book");
  for (const [i, levels] of [book.bids, book.asks].entries()) {
    if (
      levels.some(
        ([p], j) =>
          j > 0 && (i === 0 ? p >= levels[j - 1]![0] : p <= levels[j - 1]![0]),
      )
    )
      throw Error("Unsorted depth");
  }
}

export function validateTrade(t: Trade) {
  if (
    !Number.isFinite(t.at) ||
    !Number.isFinite(t.price) ||
    !Number.isFinite(t.size) ||
    !(t.price > 0 && t.size > 0 && Number.isFinite(t.price * t.size)) ||
    !t.id ||
    !["sell", "buy"].includes(t.side)
  )
    throw Error("Invalid trade");
}

function refill(t: Tracker, gain: number, at: number) {
  while (gain > 0 && t.pending.length) {
    const loss = t.pending[0]!;
    const filled = Math.min(gain, loss.size);
    t.totals.refilled += filled;
    t.totals.quote += filled * t.price;
    t.totals.wait += filled * (at - loss.at);
    loss.size -= filled;
    gain -= filled;
    if (!loss.size) t.pending.shift();
  }
}

export function analyze(
  books: readonly Snapshot[],
  trades: readonly Trade[],
  bandBps = 10,
  minTradeUsd = 0,
) {
  if (
    books.length < 2 ||
    !(bandBps > 0 && bandBps <= 10000) ||
    !Number.isFinite(minTradeUsd) ||
    minTradeUsd < 0
  )
    throw Error("Invalid window or thresholds");
  books.forEach((b, i) => {
    validateBook(b);
    if (!Number.isFinite(b.at) || (i && b.at <= books[i - 1]!.at))
      throw Error("Expected increasing snapshot times");
  });
  const first = books[0]!,
    last = books.at(-1)!;
  const seconds = (last.at - first.at) / 1000;
  const seen = new Set<string>();
  const prints = trades
    .filter((t) => {
      validateTrade(t);
      if (
        t.at <= first.at ||
        t.at > last.at ||
        t.size * t.price < minTradeUsd ||
        seen.has(t.id)
      )
        return false;
      seen.add(t.id);
      return true;
    })
    .sort((a, b) => a.at - b.at);
  const trackers = new Map<string, Tracker>();
  let cursor = 0;
  for (let i = 1; i < books.length; i++) {
    const before = books[i - 1]!,
      after = books[i]!;
    const volume = new Map<string, number>();
    while (cursor < prints.length && prints[cursor]!.at <= after.at) {
      const t = prints[cursor++]!;
      const key = (t.side === "buy" ? "ask" : "bid") + t.price;
      volume.set(key, (volume.get(key) ?? 0) + t.size);
    }
    for (const side of ["bid", "ask"] as const) {
      const prev = side === "bid" ? before.bids : before.asks;
      const next = side === "bid" ? after.bids : after.asks;
      const touch = prev[0]![0],
        tail = next.at(-1)![0];
      const old = new Map(prev),
        current = new Map(next);
      // A vanished top level may return. A level beyond the visible tail is unknown.
      const prices = new Set(old.keys());
      for (const t of trackers.values())
        if (t.side === side && t.pending.length) prices.add(t.price);
      for (const price of prices) {
        const key = side + price;
        const tracker = trackers.get(key);
        if (side === "bid" ? price < tail : price > tail) {
          if (tracker) tracker.pending = [];
          continue;
        }
        const delta = (current.get(price) ?? 0) - (old.get(price) ?? 0);
        if (delta > 0 && tracker) refill(tracker, delta, after.at);
        // Allow one unit of floating-point error at an inclusive band boundary.
        if (
          delta >= 0 ||
          Math.abs(price - touch) > touch * (bandBps / 10000 + Number.EPSILON)
        )
          continue;
        const size = Math.min(-delta, volume.get(key) ?? 0);
        if (!size) continue;
        const t: Tracker = tracker ?? {
          price,
          side,
          pending: [],
          totals: blank(),
        };
        t.pending.push({ at: after.at, size });
        t.totals.consumed += size;
        t.totals.events++;
        trackers.set(key, t);
      }
    }
  }
  const sums = { bid: blank(), ask: blank(), all: blank() };
  const levels = Array.from(trackers.values(), ({ price, side, totals }) => {
    for (const k of Object.keys(totals) as (keyof Totals)[]) {
      sums[side][k] += totals[k];
      sums.all[k] += totals[k];
    }
    return { price, side, ...summarize(totals, seconds) };
  });
  return {
    start: first.at,
    end: last.at,
    samples: books.length,
    trades: prints.length,
    bandBps,
    minTradeUsd,
    bid: summarize(sums.bid, seconds),
    ask: summarize(sums.ask, seconds),
    ...summarize(sums.all, seconds),
    levels,
  };
}

export function rank<T extends { score: number | null }>(
  results: readonly T[],
) {
  return [...results]
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1))
    .map((r, i) => ({ ...r, rank: r.score === null ? null : i + 1 }));
}
