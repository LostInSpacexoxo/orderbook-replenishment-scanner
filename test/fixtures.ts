export const metadata: Record<string, unknown> = {
  allPerpMetas: [
    { universe: [{ name: "BTC", szDecimals: 5, maxLeverage: 20 }] },
  ],
  spotMeta: {
    tokens: [
      { index: 0, name: "USDC", szDecimals: 8 },
      { index: 1, name: "UBTC", szDecimals: 5 },
    ],
    universe: [{ name: "@1", index: 1, tokens: [1, 0] }],
  },
  perpDexs: [null],
};
