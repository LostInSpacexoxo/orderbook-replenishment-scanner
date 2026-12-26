import type { ScanReport } from "./scanner.js";

export type Format = "table" | "csv" | "json" | "ndjson";
type Result = ScanReport["results"][number];
const number = (n: number | null, digits = 2) =>
  n === null ? "-" : n.toFixed(digits);
function top(r: Result) {
  return r.levels.reduce<Result["levels"][number] | undefined>(
    (best, l) => (!best || l.score! > best.score! ? l : best),
    undefined,
  );
}
function table({ results, errors }: ScanReport) {
  const rows = [
    [
      "Rank",
      "Exchange",
      "Market",
      "Pair",
      "Bid R",
      "Ask R",
      "Bid ms",
      "Ask ms",
      "USD/s",
      "Score",
      "Top level",
    ],
    ...results.map((r) => {
      const l = top(r);
      return [
        String(r.rank ?? "-"),
        r.exchange,
        r.market,
        r.native,
        number(r.bid.ratio),
        number(r.ask.ratio),
        number(r.bid.latencyMs, 0),
        number(r.ask.latencyMs, 0),
        number(r.usdPerSec),
        number(r.score, 1),
        l ? l.side + " " + l.price : "-",
      ];
    }),
  ];
  const widths = rows[0]!.map((_, i) =>
    Math.max(...rows.map((row) => row[i]!.length)),
  );
  const lines = rows.map((row) =>
    row
      .map((v, i) => v.padEnd(widths[i]!))
      .join("  ")
      .trimEnd(),
  );
  lines.splice(1, 0, widths.map((w) => "-".repeat(w)).join("  "));
  return [
    ...lines,
    ...errors.map(
      (e) => `! ${e.exchange} ${e.market} ${e.native} - ${e.error}`,
    ),
  ].join("\n");
}

function csv({ results, errors }: ScanReport) {
  const metrics = [
    "consumed",
    "refilled",
    "ratio",
    "latencyMs",
    "usdPerSec",
    "score",
    "events",
  ] as const;
  const prefixes = ["bid", "ask"] as const;
  const header = [
    "exchange",
    "market",
    "symbol",
    "native",
    "rank",
    "start",
    "end",
    "samples",
    "trades",
    "bandBps",
    "minTradeUsd",
    ...metrics,
    ...prefixes.flatMap((s) => metrics.map((k) => s + "_" + k)),
    "top_side",
    "top_price",
    "top_score",
    "error",
  ];
  const rows = results.map((r) => {
    const l = top(r);
    return [
      r.exchange,
      r.market,
      r.symbol,
      r.native,
      r.rank,
      r.start,
      r.end,
      r.samples,
      r.trades,
      r.bandBps,
      r.minTradeUsd,
      ...metrics.map((k) => r[k]),
      ...prefixes.flatMap((s) => metrics.map((k) => r[s][k])),
      l?.side,
      l?.price,
      l?.score,
      "",
    ];
  });
  for (const e of errors)
    rows.push([
      e.exchange,
      e.market,
      e.symbol,
      e.native,
      ...Array<string>(header.length - 5).fill(""),
      e.error,
    ]);
  return [header, ...rows]
    .map((row) =>
      row
        .map((cell) => {
          const s = String(cell ?? "");
          return /[,"\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
        })
        .join(","),
    )
    .join("\n");
}

export function format(report: ScanReport, kind: Format = "table") {
  switch (kind) {
    case "json":
      return JSON.stringify(report, null, 2);
    case "ndjson":
      return JSON.stringify(report);
    case "table":
      return table(report);
    case "csv":
      return csv(report);
    default:
      throw Error("Invalid format");
  }
}
