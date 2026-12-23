import test from "node:test";
import assert from "node:assert/strict";
import { fetchPage } from "../../plugins/web/fetch.ts";
import { webSearchTool } from "../../plugins/web/index.ts";

const lookup = async () => [{ address: "93.184.216.34" }];
const signal = new AbortController().signal;

test("only the original host sees the URL unless reader fallback was explicitly enabled", async () => {
 const calls = [];
 const fetch = async url => { calls.push(String(url)); return new Response("unavailable", { status: 403 }); };
 for (const [url, reader] of [["https://example.test/page", false], ["https://example.test/page?private=1", true], ["https://example.test/page#fragment", true]]) {
  calls.length = 0;
  await assert.rejects(fetchPage(url, { fetch, lookup, reader }), /HTTP 403/);
  assert.deepEqual(calls, [url]);
 }
});

test("URLs containing credentials are rejected before lookup or fetch", async () => {
 let attempts = 0;
 const fail = () => { attempts++; throw Error("unexpected call"); };
 await assert.rejects(fetchPage("https://example:password@example.test/", { fetch: fail, lookup: fail, reader: true }), /credentials/);
 assert.equal(attempts, 0);
});

test("standalone search never reads ambient provider credentials even with legacy flags", async t => {
 const old = process.env.PHI_WEB_MODEL_SEARCH;
 t.after(() => { if (old === undefined) delete process.env.PHI_WEB_MODEL_SEARCH; else process.env.PHI_WEB_MODEL_SEARCH = old; });
 process.env.PHI_WEB_MODEL_SEARCH = "1";
 let lookups = 0;
 const ctx = {model: { provider: "anthropic", id: "fixture" }, modelRegistry: { getApiKeyForProvider: async () => { lookups++; } }};
 const requests = [];
 const tool = webSearchTool(undefined, async (url) => { requests.push(new URL(url).hostname); return new Response("no", {status: 503}); });
 await tool.execute("search", {queries:["fixture"]}, signal, undefined, ctx);
 assert.equal(lookups, 0);
 assert.ok(requests.length > 0);
 assert.ok(!requests.some(x => x.includes("anthropic")));
});


test("DNS failure or private redirect never triggers the external reader", async () => {
  const fail = () => assert.fail("unexpected fetch");
  await assert.rejects(fetchPage("https://example.test/", { fetch: fail, lookup: async () => [], reader: true }), /Cannot resolve/);
  await assert.rejects(fetchPage("https://example.test/", { fetch: fail, lookup: async () => { throw Error("DNS failure"); }, reader: true }), /Cannot resolve/);
  const calls = [];
  const fetch = async url => { calls.push(String(url)); return new Response(null, { status: 302, headers: { location: "http://198.18.0.5/" } }); };
  await assert.rejects(fetchPage("https://example.test/", { fetch, lookup, reader: true }), /Blocked/);
  assert.deepEqual(calls, ["https://example.test/"]);
});
