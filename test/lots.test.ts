import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import nock from "nock";
import { instruments } from "../src/markets.js";
import { lot } from "../src/orders.js";

nock.disableNetConnect();
afterEach(() => {
  nock.cleanAll();
});
const fixtures = {
  gateio: ["currency_pairs/BTC_USDT", { amount_precision: 5 }],
  kucoin: [
    "symbols/BTC-USDT",
    { code: "200000", data: { baseIncrement: "0.00001" } },
  ],
  coinbase: ["products/BTC-USD", { base_increment: "0.00001" }],
  hyperliquid: ["/info", { universe: [{ name: "BTC", szDecimals: 5 }] }],
  kraken: [
    "AssetPairs",
    { error: [], result: { XBTUSDT: { lot_decimals: 5 } } },
  ],
  htx: [
    "market-symbols",
    { status: "ok", data: [{ symbol: "btcusdt", ap: 5 }] },
  ],
  binance: [
    "exchangeInfo",
    {
      symbols: [{ filters: [{ filterType: "LOT_SIZE", stepSize: "0.00001" }] }],
    },
  ],
  bybit: [
    "instruments-info",
    {
      retCode: 0,
      result: { list: [{ lotSizeFilter: { basePrecision: "0.00001" } }] },
    },
  ],
  okx: [
    "public/instruments",
    { code: "0", msg: "", data: [{ lotSz: "0.00001" }] },
  ],
  bitget: [
    "market/instruments",
    { code: "00000", data: [{ quantityPrecision: "5" }] },
  ],
} as const;
for (const i of instruments("BTC/USDT")) {
  test(
    i.exchange + " fetches size precision through public SDK metadata",
    async () => {
      const [path, body] = fixtures[i.exchange];
      const mock = nock(/^https:\/\//);
      if (i.exchange === "hyperliquid")
        mock.post(path, { type: "meta" }).reply(200, body);
      else mock.get(new RegExp(path)).reply(200, body);
      assert.equal(Number(await lot(i)), 0.00001);
      mock.done();
    },
  );
}
