import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import nock from "nock";
import { run } from "../src/command.js";
import { format, analyze, instruments, rank } from "../src/index.js";
import type { Snapshot } from "../src/index.js";

nock.disableNetConnect();
afterEach(() => {
  nock.cleanAll();
});
const input = ["--symbol", "BTC/USDT"];
const request = [...input, "--exchanges", "binance", "--interval-ms", "3"];
async function cli(...args: string[]) {
  const out: string[] = [];
  const code = await run(args, (s) => out.push(s));
  return { out, code };
}
const book = (at: number, size: number): Snapshot => ({
  at,
  bids: [[100, size]],
  asks: [[101, 2]],
});
function mock(windows = 1) {
  return nock(/^https:\/\//)
    .get(/v3\/depth/)
    .times(3 * windows)
    .reply(200, book(0, 1))
    .get(/v3\/trades/)
    .times(2 * windows)
    .reply(200, []);
}
test("offline help and exchange list", async () => {
  assert.match((await cli("--help")).out[0]!, /--min-trade-usd/);
  assert.equal((await cli("exchanges")).out[0]!.split("\n").length, 10);
});
test("invalid commands and flags fail before any data access", async () => {
  for (const args of [
    ["other"],
    ["scan"],
    ["plan", ...input],
    ["watch", ...request, "--format", "json"],
    ["watch", ...request, "--iterations", "0"],
    ["scan", ...request, "--band-bps", "0"],
    ["scan", ...request, "--samples", "1"],
    ["scan", ...request, "--samples", "2.1"],
    ["scan", ...request, "--samples", "NaN"],
    ["scan", ...request, "--market", "bad"],
    ["scan", ...request, "--exchanges", "bybit"],
    ["scan", ...input, "--exchanges", "bad"],
    ["scan", ...input, "--format", "yaml"],
    ["plan", ...input, "--exchange", "binance", "--notional-usd", "101"],
  ]) {
    await assert.rejects(cli(...args));
  }
});
test("live disclosure precedes errors, and no secret-bearing flag is echoed", async () => {
  const warnings: string[] = [];
  await assert.rejects(
    run(
      ["plan", "--live", "--unknown-input"],
      () => {},
      (v) => warnings.push(v),
    ),
    /Invalid, repeated or incomplete option. See --help.$/,
  );
  assert.match(warnings[0]!, /SIEBLY.*0\.1%/);
});
test("watch emits one complete NDJSON object per iteration", async () => {
  const sdk = mock(2);
  const { code, out } = await cli("watch", ...request, "--iterations", "2");
  assert.equal(code, 0);
  assert.equal(out.length, 2);
  for (const line of out) {
    assert.ok(!line.includes("\n"));
    assert.equal(JSON.parse(line).results[0].samples, 3);
  }
  sdk.done();
});
test("scan JSON and dry plan through the CLI", async () => {
  const sdk = mock(2);
  const { out } = await cli("scan", ...request, "--format", "json");
  assert.equal(JSON.parse(out[0]!).results[0].exchange, "binance");
  const draft = await cli(
    "plan",
    ...input,
    "--interval-ms",
    "3",
    "--exchange",
    "binance",
    "--notional-usd",
    "25",
  );
  assert.equal(JSON.parse(draft.out[0]!).live, false);
  sdk.done();
});
test("failed venue returns safe nonzero output", async () => {
  nock(/^https:\/\//)
    .get(/v3\/depth/)
    .reply(500, { message: "upstream detail" });
  const r = await cli("scan", ...request);
  assert.equal(r.code, 1);
  assert.match(r.out[0]!, /Market data unavailable/);
  assert.doesNotMatch(r.out[0]!, /upstream/);
});
test("summary formats retain side metrics, ranking and partial errors", () => {
  const [venue, other] = instruments("BTC/USDT", ["binance", "bybit"]);
  const report = {
    results: rank([
      {
        ...venue!,
        ...analyze(
          [book(0, 2), book(1000, 1), book(2000, 2)],
          [{ id: "one", at: 10, side: "sell", price: 100, size: 2 }],
        ),
        book: book(2000, 2),
      },
    ]),
    errors: [{ ...other!, error: 'unavailable, "retry"' }],
  };
  const table = format(report);
  assert.match(
    table,
    /1 +binance +spot +BTCUSDT +1.00 +- +1000 +- +50.00 +50.0 +bid 100/,
  );
  const csv = format(report, "csv").split("\n");
  assert.equal(csv.length, 3);
  assert.equal(csv[0]!.split(",").length, csv[1]!.split(",").length);
  assert.match(csv[2]!, /"unavailable, ""retry"""$/);
  assert.deepEqual(JSON.parse(format(report, "json")), report);
  assert.deepEqual(JSON.parse(format(report, "ndjson")), report);
});
