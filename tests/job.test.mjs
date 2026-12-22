// The job extension: the job tool (start, output, stop), its result messages, the memory and process-count guard, and the
// machine-wide limit on heavy commands. Everything runs against a synthetic host and temp folders; nothing leaves the process
// except loopback HTTP to a local gate server.
import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.PI_CODING_AGENT_DIR ??= await mkdtemp(join(tmpdir(), "job-agent-")); // the default slot dir stays out of ~/.pi
const { SessionManager } = await import("@earendil-works/pi-coding-agent");
const { validateToolArguments } = await import("@earendil-works/pi-ai");
const { default: registerJob, statusText, jobProgress, jobLabel, JOB_DEFAULTS } = await import("../job/index.ts");
const { treeUse, watchMemory, psTree } = await import("../job/memory.ts");
const { isHeavy, takeSlot, tryTake } = await import("../job/slots.ts");

const GB = 2 ** 20;
const WAIT_MS = 10_000;
const TEST_TIMEOUT_MS = 15_000;
const MAX_RUNNING = 4;
const MAX_HISTORY = 32;
const quote = (value) => `'${value.replaceAll("'", `'\\''`)}'`;
const node = (script) => `${quote(process.execPath)} -e ${quote(script)}`;
const text = (result) => result.content.map((part) => part.text ?? "").join("\n");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const forever = node("setInterval(() => {}, 1000)");

/** A synthetic Pi host: it records tools, handlers and the messages the extension sends into the session. */
function harness(t, { mode = "tui", options } = {}) {
	let tool;
	const handlers = new Map();
	const messages = [];
	const events = new EventEmitter();
	const statuses = new Map();
	registerJob({
		registerTool(value) { assert.equal(tool, undefined, "one tool only"); tool = value; },
		on(name, handler) { handlers.set(name, handler); },
		sendMessage(message, sendOptions) { messages.push({ message, options: sendOptions }); events.emit("wake", message); },
	}, options);
	const ctx = {
		cwd: process.cwd(), mode, hasUI: true, sessionManager: SessionManager.inMemory(),
		ui: { setStatus: (key, value) => { if (value === undefined) statuses.delete(key); else statuses.set(key, value); } },
	};
	const call = (args, signal) => tool.execute("test", validateToolArguments(tool, { type: "toolCall", id: "test", name: tool.name, arguments: args }), signal, undefined, ctx);
	handlers.get("session_start")({}, ctx);
	t.after(() => handlers.get("session_shutdown")({}, ctx));
	return { tool, call, ctx, messages, handlers, status: () => statuses.get("jobs"), wake: () => once(events, "wake", { signal: AbortSignal.timeout(WAIT_MS) }).then(([message]) => message) };
}

// The child blocks on an HTTP response controlled by the test, not a timing guess.
async function gate(t) {
	const requests = new EventEmitter();
	const server = createServer((_req, res) => requests.emit("request", res));
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => { server.closeAllConnections(); server.close(); });
	return {
		command: node(`require('node:http').get('http://127.0.0.1:${server.address().port}', r => r.pipe(process.stdout));`),
		request: () => once(requests, "request", { signal: AbortSignal.timeout(WAIT_MS) }).then(([res]) => res),
	};
}

test("one small tool returns before completion and wakes once with stdout and stderr", { timeout: TEST_TIMEOUT_MS }, async (t) => {
	const h = harness(t);
	assert.equal(h.tool.name, "job");
	assert.match(h.tool.description, /ends, its result wakes the session/);
	assert.match(h.tool.description, /No stdin.*bash-only extension hooks/);
	assert.match(h.tool.parameters.properties.command.description, /required for start/);
	assert.match(h.tool.parameters.properties.id.description, /required for stop/);
	const g = await gate(t);
	const requested = g.request();
	const started = await h.call({ action: "start", command: `${g.command}; printf stderr >&2` });
	assert.equal(started.details.state, "running");
	const response = await requested;
	assert.equal(h.messages.length, 0);
	const wake = h.wake();
	response.end("stdout\n");
	const message = await wake;
	assert.equal(message.customType, "job-result");
	assert.equal(message.details.state, "completed");
	assert.match(message.content, /stdout\nstderr/);
	assert.deepEqual(h.messages[0].options, { triggerTurn: true, deliverAs: "followUp" });
	const listed = await h.call({ action: "output", id: started.details.id });
	assert.match(text(listed), /completed/);
	assert.equal(listed.details.exit, 0);
	assert.equal(h.messages.length, 1);
});

test("failures, timeouts and an invalid cwd each produce a single failure wake", { timeout: TEST_TIMEOUT_MS }, async (t) => {
	const h = harness(t);
	for (const [command, timeout, pattern] of [
		["printf broken >&2; exit 7", undefined, /broken[\s\S]*code 7/],
		[forever, 0.1, /timed out/],
	]) {
		const wake = h.wake();
		await h.call({ action: "start", command, timeout });
		const message = await wake;
		assert.equal(message.details.state, "failed");
		assert.match(message.content, pattern);
	}
	const failed = await h.call({ action: "output", id: "1" });
	assert.equal(failed.details.exit, 7);
	h.ctx.cwd = join(tmpdir(), "job-test-nonexistent", "cwd");
	const wake = h.wake();
	await h.call({ action: "start", command: "echo unused" });
	assert.equal((await wake).details.state, "failed");
	assert.equal(h.messages.length, 3);
});

test("stop kills a running command without waking the agent", { timeout: TEST_TIMEOUT_MS }, async (t) => {
	const h = harness(t);
	const g = await gate(t);
	const requested = g.request();
	const started = await h.call({ action: "start", command: g.command });
	const response = await requested;
	const disconnected = once(response, "close");
	const stopped = await h.call({ action: "stop", id: started.details.id });
	await disconnected;
	assert.equal(stopped.details.state, "stopped");
	assert.equal(stopped.details.exit, undefined);
	assert.equal(h.messages.length, 0);
	assert.equal((await h.call({ action: "stop", id: started.details.id })).details.state, "stopped");
});

test("shutdown and branch navigation clean jobs and suppress stale completion", { timeout: TEST_TIMEOUT_MS }, async (t) => {
	for (const event of ["session_shutdown", "session_tree"]) {
		const h = harness(t);
		const g = await gate(t);
		const requested = g.request();
		await h.call({ action: "start", command: g.command });
		const response = await requested;
		const disconnected = once(response, "close");
		await h.handlers.get(event)({}, h.ctx);
		await disconnected;
		assert.equal(h.messages.length, 0);
		if (event === "session_shutdown") await assert.rejects(h.call({ action: "output" }), /closing/);
		else assert.equal(text(await h.call({ action: "output" })), "No jobs.");
	}
});

test("large output stays bounded and the complete log is readable", { timeout: TEST_TIMEOUT_MS }, async (t) => {
	const h = harness(t);
	const wake = h.wake();
	const started = await h.call({ action: "start", command: node("process.stdout.write('line\\n'.repeat(20000))") });
	const message = await wake;
	assert.ok(Buffer.byteLength(message.content) < 6000);
	const status = await h.call({ action: "output", id: started.details.id });
	assert.ok(status.details.fullOutputPath);
	t.after(() => rm(status.details.fullOutputPath, { force: true }));
	assert.equal(await readFile(status.details.fullOutputPath, "utf8"), "line\n".repeat(20000));
});

test("the command runs in the session cwd with Pi's session environment", async (t) => {
	const h = harness(t);
	const dir = await mkdtemp(join(tmpdir(), "job-cwd-"));
	t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
	h.ctx.cwd = dir;
	const wake = h.wake();
	await h.call({ action: "start", command: node("console.log(process.cwd(), process.env.PI_SESSION_ID)") });
	const message = await wake;
	assert.ok(message.content.includes(dir));
	assert.ok(message.content.includes(h.ctx.sessionManager.getSessionId()));
});

test("keeps only the latest jobs and bounds long command previews", { timeout: TEST_TIMEOUT_MS }, async (t) => {
	const h = harness(t);
	for (let i = 0; i < MAX_HISTORY + 1; i++) {
		const wake = h.wake();
		await h.call({ action: "start", command: `: # ${"x".repeat(8000)}` });
		assert.ok((await wake).content.length < 1000);
	}
	await assert.rejects(h.call({ action: "output", id: "1" }), /Unknown/);
	assert.equal((await h.call({ action: "output", id: String(MAX_HISTORY + 1) })).details.state, "completed");
	assert.equal(text(await h.call({ action: "output" })).match(/Job /g).length, MAX_HISTORY);
});

test("validates inputs, refuses ephemeral modes, and limits concurrent jobs", async (t) => {
	const h = harness(t);
	for (const args of [{ action: "start" }, { action: "start", command: " " }, { action: "stop" }, { action: "output", id: "missing" }, { action: "start", command: "x", timeout: -1 }]) {
		await assert.rejects(async () => h.call(args));
	}
	await assert.rejects(h.call({ action: "start", command: "echo no" }, AbortSignal.abort()), /abort/i);
	for (const mode of ["print", "json"]) {
		h.ctx.mode = mode;
		await assert.rejects(h.call({ action: "start", command: "echo no" }), /persistent/);
	}
	h.ctx.mode = "rpc";
	for (let i = 0; i < MAX_RUNNING; i++) await h.call({ action: "start", command: forever });
	await assert.rejects(h.call({ action: "start", command: "echo no" }), new RegExp(`At most ${MAX_RUNNING}`));
	assert.equal(text(await h.call({ action: "output" })).match(/running/g).length, MAX_RUNNING);
});

test("the footer status counts running jobs and clears when they finish", { timeout: TEST_TIMEOUT_MS }, async (t) => {
	const h = harness(t);
	assert.equal(h.status(), undefined);
	const g = await gate(t);
	const first = g.request();
	await h.call({ action: "start", command: g.command });
	await first;
	assert.equal(h.status(), "1 job running");
	const second = g.request();
	await h.call({ action: "start", command: g.command });
	const response = await second;
	assert.equal(h.status(), "2 jobs running");
	const wake = h.wake();
	response.end("done\n");
	await wake;
	assert.equal(h.status(), "1 job running");
	await h.call({ action: "stop", id: "1" });
	assert.equal(h.status(), undefined);
});

test("the extension sends only job-result messages into the session", { timeout: TEST_TIMEOUT_MS }, async (t) => {
	const h = harness(t);
	const wake = h.wake();
	await h.call({ action: "start", command: "echo hi" });
	await wake;
	assert.ok(h.messages.every(({ message }) => message.customType === "job-result"));
	assert.deepEqual([...h.handlers.keys()].sort(), ["session_shutdown", "session_start", "session_tree", "tool_call", "tool_result"]);
});

test("a failing message send is kept on the job, not thrown", { timeout: TEST_TIMEOUT_MS }, async (t) => {
	let tool; const handlers = new Map();
	registerJob({ registerTool(value) { tool = value; }, on(name, handler) { handlers.set(name, handler); }, sendMessage() { throw new Error("session is gone"); } });
	const ctx = { cwd: process.cwd(), mode: "tui", hasUI: false, sessionManager: SessionManager.inMemory() };
	t.after(() => handlers.get("session_shutdown")({}, ctx));
	await tool.execute("x", { action: "start", command: "echo hi" }, undefined, undefined, ctx);
	let listed = "";
	for (let i = 0; i < 100 && !/not delivered/.test(listed); i++) { await sleep(50); listed = text(await tool.execute("x", { action: "output" }, undefined, undefined, ctx)); }
	assert.match(listed, /result not delivered: Error: session is gone/);
});

test("statusText, jobProgress and jobLabel", () => {
	assert.equal(statusText(0), undefined);
	assert.equal(statusText(1), "1 job running");
	assert.equal(statusText(3), "3 jobs running");
	assert.equal(statusText(1, "train 5/10"), "train 5/10");
	assert.equal(statusText(2, "train 5/10"), "2 jobs running, train 5/10");
	assert.equal(jobProgress("step 3/10\nstep 4/10"), "4/10", "the last one wins");
	assert.equal(jobProgress("100%|##| 7/20 [00:01]"), "7/20");
	assert.equal(jobProgress("done 11/10 and 2024/12/19 and 1/1"), undefined, "over total, dates and single steps are not progress");
	assert.equal(jobProgress("no numbers"), undefined);
	assert.equal(jobLabel("cd /srv/app && python3 scripts/train_model.py --fast"), "train_model");
	assert.equal(jobLabel("npm run build"), "build");
	assert.equal(jobLabel("awk '/x/{f=1} f && /^y/' log.txt"), "awk");
	assert.equal(jobLabel("FOO=1 node --test"), "job");
});

test("a running job that prints N/M shows it in the footer", { timeout: TEST_TIMEOUT_MS }, async (t) => {
	const h = harness(t);
	await h.call({ action: "start", command: "printf 'epoch 3/10\\n'; sleep 30" });
	for (let i = 0; i < 100 && !h.status()?.includes("3/10"); i++) await sleep(50);
	assert.equal(h.status(), "printf 3/10", "one job shows its own label and progress");
});

test("memory guard: warns once above warnGB, kills above killGB and the end says why", { timeout: TEST_TIMEOUT_MS }, async (t) => {
	let kb = GB;
	const reads = [];
	const read = async (pid) => { reads.push(pid); return { kb, procs: 1 }; };
	const h = harness(t, { options: { read, limits: () => ({ ...JOB_DEFAULTS, everySeconds: 1 }), tickMs: 20 } });
	const started = await h.call({ action: "start", command: "sleep 30" });
	await sleep(120);
	assert.ok(reads.length > 0 && reads.every((pid) => Number.isInteger(pid) && pid > 1), "the guard reads the job shell's own pid");
	assert.equal(h.messages.length, 0, "under the warn cap: nothing");
	kb = 5 * GB;
	assert.match((await h.wake()).content, /Job 1 uses 5\.0 GB of memory, above 4 GB/);
	await sleep(100);
	assert.equal(h.messages.length, 1, "warned once");
	kb = 9 * GB;
	assert.match((await h.wake()).content, /Job 1: failed \(killed: its processes used 9\.0 GB of memory, above the 8 GB cap/);
	assert.equal((await h.call({ action: "output", id: started.details.id })).details.state, "failed");
});

test("process cap: a fake tree counts its processes; 80% warns once, above the cap kills and says why", async () => {
	assert.equal(JOB_DEFAULTS.maxProcs, 64);
	assert.equal(JOB_DEFAULTS.heavySlots, 2);
	const rootRss = 100, childRss = 50, children = 70;
	const ps = [`10 1 ${rootRss}`, ...Array.from({ length: children }, (_, i) => `${100 + i} 10 ${childRss}`), "999 1 5"].join("\n");
	assert.deepEqual(treeUse(ps, 10), { kb: rootRss + children * childRss, procs: children + 1 });
	assert.equal(treeUse(ps, 12345), undefined);
	let procs = 10;
	const warns = [], kills = [];
	const watch = watchMemory("7", { warn: (m) => warns.push(m), kill: (r) => kills.push(r), read: async () => ({ kb: 1, procs }), tickMs: 10 });
	writeFileSync(watch.prefix.match(/> '(.+)'$/)[1], String(process.pid));
	await sleep(50);
	assert.equal(warns.length + kills.length, 0);
	procs = 55; await sleep(60);
	assert.equal(warns.length, 1);
	assert.match(warns[0], /55 processes, over 80% of the 64 cap/);
	procs = 71; await sleep(60);
	assert.deepEqual(kills, ["killed: 71 processes over the 64 cap (maxProcs)"]);
	watch.stop();
});

test("memory guard: the real reader sums a process tree's RSS", async () => {
	const { kb } = await psTree(process.pid);
	assert.ok(kb > 1000, `node itself uses some memory (${kb} KB)`);
	assert.equal(await psTree(999999), undefined);
});

test("heavy classifier: installs, test suites and browser runs; everything else is light", () => {
	for (const c of ["npm ci --no-audit", "cd x && npm install", "pnpm install", "yarn", "yarn install", "node --test tests/a.test.mjs", "NODE_ENV=test node --import ./h.mjs --test x", "node scripts/test.mjs --tier pr", "npm test", "npm run test:unit", "pytest -q", "uv run pytest", "npx vitest run", "npx playwright test"]) assert.ok(isHeavy(c), c);
	for (const c of ["ls", "git status", "node scripts/checks.mjs", "npm run build", "cat package.json | grep test", "gh pr list", "rg pytest docs"]) assert.ok(!isHeavy(c), c);
});

test("slots: a third heavy waits, names the holders, takes the slot when one frees; a dead pid's slot is freed", async () => {
	const dir = mkdtempSync(join(tmpdir(), "slots-"));
	const a = await takeSlot({ cmd: "npm test", session: "alpha", n: 2, dir });
	const b = await takeSlot({ cmd: "npx playwright test", session: "beta", n: 2, dir });
	let said = "";
	const c = takeSlot({ cmd: "npm ci", session: "me", n: 2, dir, tickMs: 10, onWait: (m) => { said = m; } });
	await sleep(40);
	assert.equal(said, "waiting for a heavy slot: 2 busy (alpha: npm test, beta: playwright)");
	a.release();
	const got = await c;
	assert.ok(got.release, "took the freed slot");
	assert.ok(got.waitedMs >= 30);
	b.release(); got.release();
	assert.deepEqual(readdirSync(dir), []);
	mkdirSync(dir, { recursive: true });
	for (const i of [0, 1]) writeFileSync(join(dir, `heavy-${i}`), JSON.stringify({ pid: 999990 + i, session: "gone", cmd: "npm ci", at: 1 }));
	assert.ok(tryTake({ pid: process.pid, session: "me", cmd: "npm test", at: 2 }, 2, dir).path, "a stale slot (dead pid) is freed and taken");
});

test("slots: a timeout or an abort resolves with the holders instead of a slot", async () => {
	const dir = mkdtempSync(join(tmpdir(), "slots-"));
	const a = await takeSlot({ cmd: "npm test", session: "alpha", n: 1, dir });
	const timedOut = await takeSlot({ cmd: "npm ci", session: "me", n: 1, dir, tickMs: 10, timeoutMs: 30 });
	assert.equal(timedOut.timedOut, true);
	assert.equal(timedOut.holders.length, 1);
	const aborted = await takeSlot({ cmd: "npm ci", session: "me", n: 1, dir, tickMs: 10, signal: AbortSignal.abort() });
	assert.equal(aborted.timedOut, true);
	a.release();
});

function bashHarness(dir) {
	const handlers = new Map();
	registerJob({ registerTool() {}, on(name, handler) { handlers.set(name, handler); }, sendMessage() {} }, { slotDir: dir, slotTickMs: 10 });
	const ctx = { cwd: "/work/me", sessionManager: { getSessionName: () => "me" } };
	return {
		call: (id, command, timeout) => handlers.get("tool_call")({ toolName: "bash", toolCallId: id, input: { command, timeout } }, ctx),
		result: (id) => handlers.get("tool_result")({ toolName: "bash", toolCallId: id, content: [{ type: "text", text: "out" }] }),
	};
}

test("bash: light passes at once; heavy waits then runs and frees; a timeout blocks naming holders; a result releases", async () => {
	const dir = mkdtempSync(join(tmpdir(), "slots-bash-")), h = bashHarness(dir);
	const a = await takeSlot({ cmd: "npm test", session: "alpha", n: 2, dir });
	const b = await takeSlot({ cmd: "npx playwright test", session: "beta", n: 2, dir });
	assert.equal(await h.call("l", "git status"), undefined, "light is never delayed");
	const blocked = await h.call("t", "npm ci", 0.05);
	assert.equal(blocked.block, true);
	assert.match(blocked.reason, /no heavy slot within 0.05 s: 2 busy \(alpha: npm test, beta: playwright\)/);
	const waiting = h.call("w", "npm ci", 5);
	setTimeout(() => a.release(), 60);
	assert.equal(await waiting, undefined, "ran after a slot freed");
	assert.match(h.result("w").content[0].text, /^waited \d+ s for a heavy slot: held by alpha \(npm test\), beta \(npx playwright test\)/);
	assert.equal(readdirSync(dir).length, 1, "its slot is freed on the result; only b's remains");
	await h.call("e", "pytest", 5);
	assert.equal(readdirSync(dir).length, 2);
	assert.equal(h.result("e"), undefined, "no wait, no note");
	assert.equal(readdirSync(dir).length, 1);
	b.release();
});

test("a heavy job waits for a slot, tells its session, then starts by itself", { timeout: TEST_TIMEOUT_MS }, async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "slots-job-"));
	const holder = await takeSlot({ cmd: "npm test", session: "alpha", n: 1, dir });
	const h = harness(t, { options: { slotDir: dir, slotTickMs: 10, limits: () => ({ heavySlots: 1 }) } });
	const notice = h.wake();
	const started = await h.call({ action: "start", command: "npm() { echo ran; }; npm test" });
	const waiting = await notice;
	assert.match(waiting.content, /Job 1 is waiting for a heavy slot: 1 busy \(alpha: npm test\); it starts by itself/);
	assert.deepEqual(h.messages[0].options, { triggerTurn: false });
	assert.match(text(await h.call({ action: "output", id: started.details.id })), /running/);
	const done = h.wake();
	holder.release();
	const end = await done;
	assert.equal(end.details.state, "completed");
	assert.match(end.content, /ran/);
	assert.deepEqual(readdirSync(dir), [], "the job freed its slot");
});
