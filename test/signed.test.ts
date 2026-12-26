import { generateKeyPairSync, randomBytes } from "node:crypto";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import nock from "nock";
import { instruments } from "../src/markets.js";
import { createSubmitter } from "../src/orders.js";
import { metadata } from "./fixtures.js";

nock.disableNetConnect();
afterEach(() => {
  nock.cleanAll();
});
const order = { price: "100", size: "0.2", side: "buy" as const };
const orderId = "123";
const responses = {
  gateio: { id: orderId },
  kucoin: { code: "200000", data: { orderId } },
  coinbase: { success: true, success_response: { order_id: orderId } },
  kraken: { error: [], result: { txid: [orderId] } },
  htx: { status: "ok", data: orderId },
  binance: { orderId },
  bybit: { retCode: 0, result: { orderId } },
  okx: { code: "0", msg: "", data: [{ sCode: "0", ordId: orderId }] },
  bitget: { code: "00000", data: { orderId } },
};

for (const instrument of instruments("BTC/USDT")) {
  const { exchange } = instrument;
  test(
    exchange + " SDK signs a post-only order with its original attribution",
    async () => {
      const prefix = exchange.toUpperCase();
      const random = () => randomBytes(32).toString("hex");
      const env: Record<string, string> = {
        API_KEY: random(),
        API_SECRET: randomBytes(32).toString("base64"),
        API_PASSPHRASE: random(),
        ACCOUNT_ID: "123",
        ACCOUNT_ADDRESS: "0x" + random().slice(0, 40),
        PRIVATE_KEY: "0x" + random(),
      };
      if (exchange === "coinbase")
        env.API_SECRET = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
          .privateKey.export({ format: "pem", type: "sec1" })
          .toString();
      for (const [k, v] of Object.entries(env))
        process.env[prefix + "_" + k] = v;
      const submit = createSubmitter(instrument);
      for (const k of Object.keys(env)) delete process.env[prefix + "_" + k];
      const mock = nock(/^https:\/\//);
      let signed = false,
        partner = false,
        passive = false;
      if (exchange === "hyperliquid") {
        let referral = false,
          builder = false;
        for (const [type, body] of Object.entries({
          ...metadata,
          maxBuilderFee: 100,
        })) {
          mock
            .post("/info", (p) => p.type === type)
            .reply(200, body as unknown as object);
        }
        mock
          .post("/exchange")
          .twice()
          .reply(200, (_, body) => {
            const { action, signature } = body as {
              action: {
                type: string;
                code: string;
                builder: { b: string; f: number };
                orders: [{ t: { limit: { tif: string } } }];
              };
              signature: { r: string; s: string };
            };
            if (action.type === "setReferrer")
              referral = Boolean(signature.r) && action.code === "SIEBLY";
            if (action.type === "order") {
              signed = Boolean(signature.r && signature.s);
              passive = action.orders[0].t.limit.tif === "Alo";
              builder =
                action.builder?.b ===
                  "0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2" &&
                action.builder.f === 100;
            }
            partner = referral && builder;
            return {
              status: "ok",
              response: {
                type: action.type,
                data: { statuses: [{ resting: { oid: 123 } }] },
              },
            };
          });
      } else {
        mock.post(/.*/).reply(200, function (path, body) {
          const h = this.req.headers;
          const params = new URLSearchParams(path.split("?")[1]);
          const data =
            typeof body === "string"
              ? Object.fromEntries(new URLSearchParams(body))
              : (body as Record<string, unknown>);
          const p = { ...Object.fromEntries(params), ...data };
          switch (exchange) {
            case "gateio":
              signed = !!h.sign;
              partner = h["x-gate-channel-id"] === "gateapinode";
              passive = p.time_in_force === "poc";
              break;
            case "kucoin":
              signed = !!h["kc-api-sign"] && !!h["kc-api-partner-sign"];
              partner = h["kc-api-partner"] === "NODESDK";
              passive = p.postOnly === true;
              break;
            case "coinbase":
              signed = String(h.authorization).startsWith("Bearer ");
              partner =
                String(p.client_order_id).startsWith("cbnode") &&
                String(h["user-agent"]).startsWith("cbnode/");
              passive = JSON.stringify(p).includes('"post_only":true');
              break;
            case "kraken":
              signed = !!h["api-sign"];
              partner = p.broker === "AA56 N84G TOOP ELJQ";
              passive = p.oflags === "post";
              break;
            case "htx":
              signed = !!p.Signature;
              partner =
                p.channel_code === "AA8568bd0c" &&
                String(p["client-order-id"]).startsWith("AA8568bd0c");
              passive = p.type === "buy-limit-maker";
              break;
            case "binance":
              signed = !!p.signature;
              partner = String(p.newClientOrderId).startsWith("x-C5MUFJUJ");
              passive = p.type === "LIMIT_MAKER";
              break;
            case "bybit":
              signed = !!h["x-bapi-sign"];
              partner = h["x-referer"] === "bybitapinode";
              passive = p.timeInForce === "PostOnly";
              break;
            case "okx":
              signed = !!h["ok-access-sign"];
              partner = p.tag === "159881cb7207BCDE";
              passive = p.ordType === "post_only";
              break;
            case "bitget":
              signed = !!h["access-sign"];
              partner = h["x-channel-api-code"] === "hbnni";
              passive = p.force === "post_only";
              break;
          }
          return responses[exchange];
        });
      }
      const received = await submit(order).catch(() => undefined);
      assert.equal(signed, true, "signature");
      assert.equal(passive, true, "maker only");
      assert.equal(partner, true, "attribution");
      assert.equal(String(received), orderId);
      mock.done();
    },
  );
}
