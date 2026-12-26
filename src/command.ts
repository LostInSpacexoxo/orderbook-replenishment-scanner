import { parseArgs } from "node:util";
import { exchanges } from "./markets.js";
import type { Exchange, Selection } from "./markets.js";
import { scan, watch } from "./scanner.js";
import { format } from "./format.js";
import type { Format } from "./format.js";
import { plan, disclosure } from "./planner.js";

const help = `orderbook-replenishment-scanner 0.1.0

  scan --symbol BTC/USDT [--exchanges all|binance,bybit] [--format table|json|csv|ndjson]
  watch --symbol BTC/USDT [--exchanges all] [--iterations 5] [--format ndjson|table]
  plan --symbol BTC/USDT --exchange binance --notional-usd 25 [--live]
  exchanges
  --help

Sampling defaults
  --samples 3 --interval-ms 1000 (watch 1500) --band-bps 10 --min-trade-usd 0
  --market auto|spot|perp|both (auto selects spot except Hyperliquid perp)

Plans are dry by default and use the auto market. Max $100 total and 3 post-only orders.
${disclosure}`;

const flags = {
  scan: ["exchanges", "market", "format"],
  watch: ["exchanges", "market", "format", "iterations"],
  plan: ["exchange", "notional-usd", "live"],
};

function parse(command: keyof typeof flags, args: string[]) {
  const allowed = [
    "symbol",
    "samples",
    "interval-ms",
    "band-bps",
    "min-trade-usd",
    ...flags[command],
  ];
  const options: Record<string, { type: "string" | "boolean" }> =
    Object.create(null);
  for (const name of allowed)
    options[name] = { type: name === "live" ? "boolean" : "string" };
  try {
    const { values, tokens } = parseArgs({ args, options, tokens: true });
    if (Object.keys(values).length !== tokens.length) throw Error();
    return values;
  } catch {
    throw Error("Invalid, repeated or incomplete option. See --help.");
  }
}

export async function run(
  argv: string[],
  out = (s: string) => console.log(s),
  warn = (s: string) => console.error(s),
) {
  const [command, ...args] = argv;
  if (argv.includes("--live")) warn(disclosure);
  if (!command || argv.includes("--help") || argv.includes("-h")) {
    out(help);
    return 0;
  }
  if (command === "exchanges" && !args.length) {
    out(
      exchanges
        .map(
          (e) =>
            e.padEnd(14) +
            (e === "coinbase" ? "spot" : "spot, perp") +
            (e === "hyperliquid" ? " (default perp)" : ""),
        )
        .join("\n"),
    );
    return 0;
  }
  if (command !== "scan" && command !== "watch" && command !== "plan")
    throw Error("Invalid command. See --help.");
  const values = parse(command, args);
  const get = (key: string) =>
    typeof values[key] === "string" ? values[key] : undefined;
  function num(key: string) {
    const value = get(key);
    if (value === undefined) return undefined;
    if (!/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(Number(value)))
      throw Error("Expected a number for --" + key);
    return Number(value);
  }
  const symbol = get("symbol");
  if (!symbol) throw Error("Missing --symbol");
  const options = {
    symbol,
    samples: num("samples"),
    intervalMs: num("interval-ms"),
    bandBps: num("band-bps"),
    minTradeUsd: num("min-trade-usd"),
  };
  if (command === "plan") {
    const exchange = get("exchange") as Exchange;
    const notionalUsd = num("notional-usd");
    if (!exchange || notionalUsd === undefined)
      throw Error("Plan requires --exchange and --notional-usd");
    out(
      JSON.stringify(
        await plan({
          ...options,
          exchange,
          notionalUsd,
          live: values.live === true,
        }),
        null,
        2,
      ),
    );
    return 0;
  }
  const watching = command === "watch";
  const kind = (get("format") ?? (watching ? "ndjson" : "table")) as Format;
  if (
    !(
      watching ? ["table", "ndjson"] : ["table", "json", "csv", "ndjson"]
    ).includes(kind)
  )
    throw Error("Invalid format");
  const selection = (get("exchanges") ?? "all").toLowerCase();
  const request = {
    ...options,
    exchanges:
      selection === "all" ? undefined : (selection.split(",") as Exchange[]),
    market: get("market") as Selection | undefined,
  };
  const reports = watching
    ? watch({ ...request, iterations: num("iterations") })
    : [await scan(request)];
  let exit = 0;
  for await (const report of reports) {
    out(format(report, kind));
    if (!report.results.length) exit = 1;
  }
  return exit;
}
