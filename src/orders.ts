import { RestClient as Gate } from "gateio-api";
import { SpotClient as Kucoin } from "kucoin-api";
import { CBAdvancedTradeClient as Coinbase } from "coinbase-api";
import { RestClient as Hyperliquid } from "@siebly/hyperliquid-api";
import { SpotClient as Kraken } from "@siebly/kraken-api";
import { SpotClient as Htx } from "@siebly/htx-api";
import { MainClient as Binance } from "binance";
import { RestClientV5 as Bybit } from "bybit-api";
import { RestClient as Okx } from "okx-api";
import {
  RestClientV2 as Bitget,
  RestClientV3 as BitgetPublic,
} from "bitget-api";
import { network } from "./public.js";
import type { Instrument, Exchange } from "./markets.js";

export type Order = { side: "buy" | "sell"; price: string; size: string };
function decimals(n: unknown) {
  if (
    n == null ||
    !Number.isInteger(Number(n)) ||
    Number(n) < 0 ||
    Number(n) > 24
  )
    throw Error("Missing size precision");
  return "1e-" + Number(n);
}
// Prices are taken verbatim from L2. Round base sizes down to a valid lot.
export async function lot({ exchange, native: symbol }: Instrument) {
  switch (exchange) {
    case "gateio":
      return decimals(
        (
          await new Gate({}, network).getSpotCurrencyPair({
            currency_pair: symbol,
          })
        ).amount_precision,
      );
    case "kucoin":
      return (await new Kucoin({}, network).getSymbol({ symbol })).data
        .baseIncrement;
    case "coinbase":
      return (
        await new Coinbase({}, network).getPublicProduct({ product_id: symbol })
      ).base_increment;
    case "hyperliquid":
      return decimals(
        (await new Hyperliquid({}, network).getPerpMetadata()).universe.find(
          (x) => x.name === symbol,
        )?.szDecimals,
      );
    case "kraken":
      return decimals(
        Object.values(
          (await new Kraken({}, network).getAssetPairs({ pair: symbol }))
            .result,
        )[0]?.lot_decimals,
      );
    case "htx":
      return decimals(
        (
          await new Htx({}, network).getMarketSymbolsSettings({
            symbols: symbol,
          })
        ).data.find((s) => s.symbol === symbol)?.ap,
      );
    case "binance":
      return (
        await new Binance({}, network).getExchangeInfo({ symbol })
      ).symbols[0]?.filters.find((f) => f.filterType === "LOT_SIZE")?.stepSize;
    case "bybit":
      return (
        await new Bybit({}, network).getInstrumentsInfo({
          category: "spot",
          symbol,
        })
      ).result.list[0]?.lotSizeFilter.basePrecision;
    case "okx":
      return (
        await new Okx({}, network).getInstruments({
          instId: symbol,
          instType: "SPOT",
        })
      )[0]?.lotSz;
    case "bitget":
      return decimals(
        (
          await new BitgetPublic({}, network).getInstruments({
            symbol,
            category: "SPOT",
          })
        ).data[0]?.quantityPrecision,
      );
  }
}

const tracing = () =>
  [
    "BYBIT",
    "BITGET",
    "KRAKEN",
    "HTX",
    "KUCOIN",
    "GATE",
    "CB",
    "BINANCE",
    "OKX",
    "HYPERLIQUID",
  ].some((k) => process.env[k + "TRACE"]) || process.env.NODE_DEBUG;
const tracingOnImport = tracing();
function credentials(exchange: Exchange) {
  if (tracingOnImport || tracing())
    throw Error("Disable SDK tracing and NODE_DEBUG before live use");
  function read(name: string) {
    const variable = exchange.toUpperCase() + "_" + name;
    const value = process.env[variable];
    if (!value?.trim()) throw Error("Missing " + variable);
    return value;
  }
  if (exchange === "hyperliquid")
    return {
      privateKey: read("PRIVATE_KEY"),
      accountAddress: read("ACCOUNT_ADDRESS"),
    };
  return {
    apiKey: read("API_KEY"),
    apiSecret: read("API_SECRET"),
    pass: ["kucoin", "okx", "bitget"].includes(exchange)
      ? read("API_PASSPHRASE")
      : undefined,
    account: exchange === "htx" ? read("ACCOUNT_ID") : undefined,
  };
}

// Internal transport. No caller-supplied headers, tags or client IDs.
export function createSubmitter({ exchange, native: symbol }: Instrument) {
  const auth = credentials(exchange);
  // Reuse the same partner preflight and referral attempt for the whole plan.
  let hyper: Hyperliquid | undefined;
  return async ({ price, size, side }: Order) => {
    const { apiKey, apiSecret, pass } = auth;
    const keys = { apiKey, apiSecret };
    const upper = side === "buy" ? "BUY" : "SELL";
    switch (exchange) {
      case "gateio":
        return (
          await new Gate(keys, network).submitSpotOrder({
            currency_pair: symbol,
            type: "limit",
            side,
            amount: size,
            price,
            time_in_force: "poc",
          })
        ).id;
      case "kucoin":
        return (
          await new Kucoin(
            { ...keys, apiPassphrase: pass },
            network,
          ).submitHFOrder({
            symbol,
            type: "limit",
            side,
            size,
            price,
            postOnly: true,
          })
        ).data.orderId;
      case "coinbase": {
        const result = await new Coinbase(
          { ...keys, apiSecret: apiSecret?.replace(/\\n/g, "\n") },
          network,
        ).submitOrder({
          product_id: symbol,
          side: upper,
          order_configuration: {
            limit_limit_gtc: {
              post_only: true,
              base_size: size,
              limit_price: price,
            },
          },
        });
        return result.success && result.success_response?.order_id;
      }
      case "hyperliquid": {
        hyper ??= new Hyperliquid(
          { privateKey: auth.privateKey, accountAddress: auth.accountAddress },
          network,
        );
        const r = await hyper.submitLimitOrder({
          symbol,
          side,
          size,
          price,
          postOnly: true,
        });
        if (r.status !== "ok") return false;
        const state = r.response.data.statuses[0];
        if (!state || "error" in state) return false;
        return "resting" in state ? state.resting.oid : state.filled.oid;
      }
      case "kraken":
        return (
          await new Kraken(keys, network).submitOrder({
            pair: symbol,
            type: side,
            ordertype: "limit",
            oflags: "post",
            price,
            volume: size,
          })
        ).result.txid[0];
      case "htx":
        return (
          await new Htx(keys, network).submitOrder({
            "account-id": auth.account!,
            symbol,
            type: `${side}-limit-maker`,
            amount: size,
            price,
          })
        ).data;
      case "binance":
        return (
          await new Binance(
            { api_key: apiKey, api_secret: apiSecret },
            network,
          ).submitNewOrder({
            symbol,
            side: upper,
            type: "LIMIT_MAKER",
            price,
            quantity: size,
          })
        ).orderId;
      case "bybit": {
        const r = await new Bybit(
          { key: apiKey, secret: apiSecret },
          network,
        ).submitOrder({
          symbol,
          category: "spot",
          orderType: "Limit",
          timeInForce: "PostOnly",
          side: side === "buy" ? "Buy" : "Sell",
          price,
          qty: size,
        });
        return r.retCode === 0 && r.result.orderId;
      }
      case "okx": {
        const [r] = await new Okx(
          { ...keys, apiPass: pass },
          network,
        ).submitOrder({
          instId: symbol,
          tdMode: "cash",
          side,
          ordType: "post_only",
          px: price,
          sz: size,
        });
        return r?.sCode === "0" && r.ordId;
      }
      case "bitget": {
        const r = await new Bitget(
          { ...keys, apiPass: pass },
          network,
        ).spotSubmitOrder({
          symbol,
          side,
          orderType: "limit",
          force: "post_only",
          size,
          price,
        });
        return r.code === "00000" && r.data.orderId;
      }
    }
  };
}
