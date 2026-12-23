import test from "node:test";
import assert from "node:assert/strict";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { createModels } from "@earendil-works/pi-ai/models";
import registerAnthropic, { nativeAnthropicProvider } from "../../plugins/phi-anthropic/index.ts";

test("explicit activation clones the native catalog without startup actions", async () => {
  const registered = [];
  const pi = { registerProvider: provider => registered.push(provider), on: () => assert.fail("startup hook"), setModel: () => assert.fail("model rewrite") };
  await registerAnthropic(pi, { activation: {} });
  assert.equal(registered.length, 0);
  await registerAnthropic(pi, { activation: { anthropic: true } });
  const [alias] = registered;
  const native = anthropicProvider();
  assert.equal(alias.id, "phi-anthropic");
  assert.ok(alias.getModels().length > 0);
  assert.deepEqual(alias.getModels(), native.getModels().map(m => ({ ...m, provider: alias.id })));
  assert.notEqual(alias.getModels()[0], native.getModels()[0]);
  assert.equal(typeof alias.auth.oauth.login, "function");
  assert.equal(alias.auth.apiKey, undefined);
});

test("native resolver does not use another provider's login, API-key credentials or ambient auth", async () => {
  const seen = [];
  let stored;
  const credentials = { read: async id => { seen.push(id); return stored; }, modify: () => assert.fail("credential write"), list: () => assert.fail("credential scan"), delete: () => assert.fail("credential deletion") };
  const authContext = { env: () => assert.fail("ambient credential lookup"), fileExists: () => assert.fail("credential file discovery") };
  const models = createModels({ credentials, authContext });
  const alias = await nativeAnthropicProvider();
  models.setProvider(alias);
  assert.equal(await models.getAuth(alias.id), undefined);
  stored = { type: "api_key", key: "synthetic-key" };
  assert.equal(await models.getAuth(alias.id), undefined);
  assert.equal(await models.getAuth(alias.id, { apiKey: "synthetic-key" }), undefined);
  assert.deepEqual(seen, Array(3).fill(alias.id));
});
