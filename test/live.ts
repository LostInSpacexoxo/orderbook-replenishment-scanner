import { setTimeout as delay } from "node:timers/promises";
import { instruments } from "../src/markets.js";
import { openFeed } from "../src/public.js";
if (process.env.RUN_LIVE_TESTS !== "1") {
  console.error("Disabled. Set RUN_LIVE_TESTS=1 for public market reads.");
  process.exit(1);
}
await Promise.all(
  instruments("BTC/USDT").map(async (instrument) => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const feed = await openFeed(instrument);
        const book = await feed.book();
        const trades = await feed.trades();
        if (!trades.length) throw Error();
        console.log(
          instrument.exchange,
          instrument.native,
          book.bids.length,
          book.asks.length,
          trades.length,
        );
        return;
      } catch {
        if (attempt < 3) await delay(attempt * 1500);
      }
    }
    console.error(instrument.exchange, "public read failed");
    process.exitCode = 1;
  }),
);
