export const exchanges = [
  "gateio",
  "kucoin",
  "coinbase",
  "hyperliquid",
  "kraken",
  "htx",
  "binance",
  "bybit",
  "okx",
  "bitget",
] as const;
export type Exchange = (typeof exchanges)[number];
export type Market = "spot" | "perp";
export type Selection = Market | "auto" | "both";
export type Instrument = {
  exchange: Exchange;
  market: Market;
  symbol: string;
  native: string;
};

export function instruments(
  symbol: string,
  venues: readonly Exchange[] = exchanges,
  selection: Selection = "auto",
): Instrument[] {
  const match = /^([A-Z0-9]{1,20})\/(USD|USDC|USDT)$/.exec(
    symbol.toUpperCase(),
  );
  if (!match || match[1] === match[2])
    throw Error("Expected BASE/USD, BASE/USDT or BASE/USDC");
  if (!["auto", "both", "spot", "perp"].includes(selection))
    throw Error("Invalid market");
  if (!venues.length || venues.some((v) => !exchanges.includes(v)))
    throw Error("Unknown or empty exchange selection");
  const base = match[1]!,
    quote = match[2]!;
  const result: Instrument[] = [];
  for (const exchange of new Set(venues)) {
    const markets: Market[] =
      selection === "both"
        ? ["spot", "perp"]
        : selection === "auto"
          ? [exchange === "hyperliquid" ? "perp" : "spot"]
          : [selection];
    for (const market of markets) {
      const perp = market === "perp";
      if (exchange === "coinbase" && perp) continue;
      let native = base + quote;
      const xbt = base === "BTC" ? "XBT" : base;
      switch (exchange) {
        case "gateio":
          native = base + "_" + quote;
          break;
        case "kucoin":
          native = perp ? xbt + quote + "M" : base + "-" + quote;
          break;
        case "coinbase":
          native = base + "-USD";
          break;
        case "hyperliquid":
          native = perp ? base : base + "/USDC";
          break;
        case "kraken":
          native = perp ? "PF_" + xbt + "USD" : xbt + quote;
          break;
        case "htx":
          native = perp ? base + "-" + quote : native.toLowerCase();
          break;
        case "okx":
          native = base + "-" + quote + (perp ? "-SWAP" : "");
          break;
      }
      result.push({ exchange, market, symbol: symbol.toUpperCase(), native });
    }
  }
  if (!result.length) throw Error("Unsupported market selection");
  return result;
}
