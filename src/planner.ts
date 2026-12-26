import { Decimal } from "decimal.js";
import { instruments } from "./markets.js";
import type { Exchange } from "./markets.js";
import { observe } from "./scanner.js";
import type { ScanOptions } from "./scanner.js";
import { credentials, lot, submit } from "./orders.js";
import type { Order } from "./orders.js";

const Money = Decimal.clone({ precision: 80, rounding: Decimal.ROUND_DOWN });
export const disclosure =
  "Hyperliquid SDK uses referral SIEBLY and a 0.1% builder-fee approval. A main wallet may approve it automatically.";
export type PlanOptions = Omit<ScanOptions, "market" | "exchanges"> & {
  exchange: Exchange;
  notionalUsd: number;
  live?: boolean;
};
type Observation = Awaited<ReturnType<typeof observe>>;
function budget(amount: number) {
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100)
    throw Error("Notional must be positive and at most $100");
  return new Money(amount);
}

export function buildOrders(
  { levels, book }: Pick<Observation, "levels" | "book">,
  amount: number,
  step: string,
) {
  const total = budget(amount);
  const lotSize = new Money(step);
  if (!lotSize.isFinite() || lotSize.lte(0)) throw Error("Invalid lot");
  const candidates = levels
    .filter(
      (l) =>
        l.ratio !== null &&
        l.ratio >= 0.5 &&
        l.score !== null &&
        l.score > 0 &&
        (l.side === "bid" ? book.bids : book.asks).some(([p]) => p === l.price),
    )
    .sort((a, b) => b.score! - a.score! || b.usdPerSec - a.usdPerSec)
    .slice(0, 3);
  const orders: Order[] = [];
  let used = new Money(0);
  for (const l of candidates) {
    const price = new Money(l.price);
    const size = total
      .div(candidates.length)
      .div(price)
      .div(lotSize)
      .floor()
      .mul(lotSize);
    if (size.isZero()) continue;
    used = used.plus(size.mul(price));
    if (
      !size.isPositive() ||
      !size.isFinite() ||
      !price.isPositive() ||
      used.gt(total)
    )
      throw Error("Invalid size or total");
    orders.push({
      price: price.toFixed(),
      size: size.toFixed(),
      side: l.side === "bid" ? "buy" : "sell",
    });
  }
  return { orders, plannedUsd: used.toFixed() };
}

export async function plan(options: PlanOptions) {
  const { exchange, symbol, notionalUsd, live = false, signal } = options;
  budget(notionalUsd);
  if (typeof live !== "boolean") throw Error("Expected boolean live flag");
  const instrument = instruments(symbol, [exchange])[0]!;
  const auth = live ? credentials(exchange) : undefined;
  const observed = await observe(instrument, options).catch(() => {
    throw Error("Market data unavailable");
  });
  const step = observed.levels.some((l) => l.refilled > 0)
    ? await lot(instrument).catch(() => undefined)
    : "1";
  if (!step) throw Error("Size increment unavailable");
  const draft = buildOrders(observed, notionalUsd, String(step));
  const orderIds: string[] = [];
  if (auth) {
    for (const order of draft.orders) {
      signal?.throwIfAborted();
      const id = await submit(instrument, order, auth).catch(() => undefined);
      if (!id)
        throw Error(
          `Submission unconfirmed after ${orderIds.length} acknowledgements. Check the venue before retrying.`,
        );
      orderIds.push(String(id));
    }
  }
  return {
    ...instrument,
    live,
    notionalUsd,
    ...draft,
    orderIds,
    ...(live ? { disclosure } : {}),
  };
}
