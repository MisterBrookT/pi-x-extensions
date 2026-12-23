// @area tools @speed pr
import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import { assertPublic, fetchPage, findParagraphs, githubRepo, htmlToText, isPrivate } from "../../plugins/web/fetch.ts";
import { fetchContentTool } from "../../plugins/web/index.ts";

const publicDns = async () => [{ address: "93.184.216.34" }];
const long = "word ".repeat(100);

test("SSRF: private, loopback, link-local and mapped and reserved addresses are blocked", async () => {
	for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "169.254.169.254", "::1", "fd00::1", "::ffff:127.0.0.1", "0.0.0.0", "198.18.0.5", "192.0.2.1", "203.0.113.1", "2001:db8::1", "2002::1", "64:ff9b::808:808", "::ffff:8.8.8.8"]) assert.ok(isPrivate(ip), ip);
	for (const ip of ["93.184.216.34", "2606:4700::1"]) assert.ok(!isPrivate(ip), ip);
	await assert.rejects(assertPublic(new URL("http://localhost/")), /Blocked/);
	await assert.rejects(assertPublic(new URL("file:///etc/passwd")), /Only http/);
	// every DNS answer counts: one private record is enough to rebind
	await assert.rejects(assertPublic(new URL("https://evil.test/"), async () => [{ address: "1.1.1.1" }, { address: "127.0.0.1" }]), /Blocked internal address/);
});

test("SSRF: a redirect to an internal host is refused and Jina is not asked", async () => {
	const calls = [];
	const f = async (url) => { calls.push(String(url)); return new Response("", { status: 302, headers: { location: "http://169.254.169.254/latest" } }); };
	const tool = fetchContentTool({ fetch: f, lookup: publicDns });
	const r = await tool.execute("1", { url: "https://ok.test/" }, new AbortController().signal);
	assert.match(r.content[0].text, /Blocked internal address/);
	assert.deepEqual(calls, ["https://ok.test/"]);
});

test("HTML becomes text: scripts dropped, headings and links kept", () => {
	const { title, text } = htmlToText("<html><title>T</title><script>x()</script><h2>Head</h2><p>Hi <a href=\"https://a.test\">there</a></p></html>");
	assert.equal(title, "T");
	assert.match(text, /## Head/);
	assert.match(text, /Hi \[there\]\(https:\/\/a\.test\)/);
	assert.doesNotMatch(text, /x\(\)/);
});

test("a blocked (403) or empty page falls back to Jina Reader", async () => {
	for (const direct of [new Response("no", { status: 403 }), new Response("<html><body></body></html>", { headers: { "content-type": "text/html" } })]) {
		const calls = [];
		const f = async (url) => { calls.push(String(url)); return String(url).startsWith("https://r.jina.ai/") ? new Response(`Title: Page\n\nMarkdown Content:\n${long}`) : direct.clone(); };
		const page = await fetchPage("https://site.test/a", { fetch: f, lookup: publicDns, reader: true });
		assert.equal(page.via, "jina");
		assert.equal(page.title, "Page");
		assert.deepEqual(calls, ["https://site.test/a", "https://r.jina.ai/https://site.test/a"]);
	}
});

test("find returns only matching paragraphs; long pages are capped", async () => {
	assert.equal(findParagraphs("alpha one\n\nbeta two\n\nAlpha three", "alpha"), "alpha one\n\nAlpha three");
	const f = async () => new Response(`<p>${"x".repeat(60_000)}</p><p>needle here</p>`, { headers: { "content-type": "text/html" } });
	const tool = fetchContentTool({ fetch: f, lookup: publicDns });
	const full = await tool.execute("1", { url: "https://big.test/" }, new AbortController().signal);
	assert.equal(full.details.truncated, true);
	const found = await tool.execute("1", tool.prepareArguments({ urls: ["https://big.test/"], find: "needle" }), new AbortController().signal);
	assert.match(found.content[0].text, /needle here/);
});

test("GitHub repo URLs are recognised for cloning; file pages are not", () => {
	assert.deepEqual(githubRepo("https://github.com/nodejs/node")?.slice(1, 3), ["nodejs", "node"]);
	assert.deepEqual(githubRepo("https://github.com/a/b.git")?.slice(1, 3), ["a", "b"]);
	assert.equal(githubRepo("https://github.com/a/b/blob/main/x.ts"), null);
	assert.ok(fetchContentTool().description.length < 80);
});


test("transport dials only each hop's validated DNS result, retaining the URL for TLS", async () => {
 const seen = [], answers = ["8.8.8.8", "1.1.1.1"];
 const lookup = async host => { seen.push(host); return [{ address: answers.shift() }]; };
 const request = (url, options, receive) => {
  assert.equal(options.agent, false);
  assert.notEqual(options.rejectUnauthorized, false);
  options.lookup(url.hostname, {}, (error, address) => { assert.equal(error, null); seen.push(address); });
  const req = new EventEmitter();
  req.end = () => {
   const res = Readable.from([Buffer.from("safe")]);
   res.statusCode = url.hostname === "first.test" ? 302 : 200;
   res.headers = res.statusCode === 302 ? { location: "https://second.test/" } : { "content-type": "text/plain" };
   receive(res);
  };
  return req;
 };
 assert.equal((await fetchPage("https://first.test/", { lookup, request })).text, "safe");
 assert.deepEqual(seen, ["first.test", "8.8.8.8", "second.test", "1.1.1.1"]);
});

test("one oversized chunk is clipped before it is retained", async () => {
  let cancelled = false;
  const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(6 * 1024 * 1024).fill(120)); }, cancel() { cancelled = true; } });
  const page = await fetchPage("https://example.test/", { fetch: async () => new Response(body, { headers: { "content-type": "text/plain" } }), lookup: publicDns });
  assert.equal(page.text.length, 5 * 1024 * 1024);
  assert.equal(cancelled, true);
});
