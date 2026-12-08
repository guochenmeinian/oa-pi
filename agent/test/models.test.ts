/** 模型目录与费用。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { catalog, cost, label, publicModel, resolveModel } from "../src/models.js";
import { makeConfig, MODEL } from "./fakes.js";

test("目录：主模型在前，中转站去重", () => {
  const config = makeConfig({
    main: { provider: "deepseek", apiKey: "sk-real", baseUrl: "https://api.deepseek.com", model: "deepseek-v4-flash" },
    relay: { apiKey: "rk", baseUrl: "https://relay/v1", models: ["gpt-5.5", "deepseek-v4-flash", "claude-x"] },
    modelPrices: { "gpt-5.5": [1, 0.1, 8] },
  });
  assert.deepEqual(catalog(config).map((m) => [m.id, m.provider]),
    [["deepseek-v4-flash", "main"], ["gpt-5.5", "relay"], ["claude-x", "relay"]]);
  const gpt = resolveModel(config, "gpt-5.5")!;
  assert.equal(gpt.baseUrl, "https://relay/v1");
  assert.deepEqual(gpt.price, [1, 0.1, 8]);
  const pub = publicModel(gpt, false);
  assert.equal(pub.vendor, "OpenAI");
  assert.ok(!("apiKey" in pub));
  assert.equal(resolveModel(config)!.id, "deepseek-v4-flash");
  assert.equal(resolveModel(config, "nope"), null);
  assert.equal(label({ ...MODEL, id: "turing/gpt-5.4-mini" }), "gpt-5.4-mini");
});

test("费用 = 未命中输入 + 命中缓存输入 + 输出", () => {
  assert.equal(cost(MODEL, [{ prompt: 1000, cache_read: 400, output: 50 }]), 740 / 1e6);
  assert.equal(cost({ ...MODEL, price: null }, []), null);
});
