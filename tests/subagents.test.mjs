// Request (2026-12-22): "Stage subagents wrapper ... tiny neutral wrapper over installed upstream pi-subagents with strict
// allowlist; no identities, personal prompts or built-in role choices. No notifications. Neutral synthetic mocks."
// Everything runs against a synthetic host and a synthetic upstream; nothing is installed, spawned or sent anywhere.
import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const { subagentParameters, subagentRequest, simplifySubagent } = await import("../subagents/contract.ts");
const { wrapSubagents } = await import("../subagents/wrap.ts");

const AGENTS = ["alpha", "beta"];
const task = (agent, text = "do the thing") => ({ agent, task: text });

test("only listed agents can be started; the schema and the executor agree", () => {
	const schema = subagentParameters(AGENTS);
	assert.deepEqual(schema.properties.tasks.items.properties.agent.enum, AGENTS);
	assert.doesNotThrow(() => subagentRequest({ action: "start", tasks: [task("alpha")] }, AGENTS));
	assert.throws(() => subagentRequest({ action: "start", tasks: [task("gamma")] }, AGENTS), /not an allowed agent: gamma/);
	assert.throws(() => subagentParameters([]), /at least one allowed agent/);
});

test("one task starts one async child; several run in parallel from data, never from task text", async () => {
	assert.deepEqual(subagentRequest({ action: "start", tasks: [task("alpha", "x")] }, AGENTS), { agent: "alpha", task: "x", async: true, context: "fresh" });
	const tasks = [task("alpha", 'quote " ` ${evil()} ;'), task("beta", "second")];
	const request = subagentRequest({ action: "start", tasks, context: "fork", worktree: true }, AGENTS);
	assert.equal(request.context, "fork");
	assert.equal(request.worktree, true);
	let received;
	await new Function("runs", `return (async () => {${request.options.script}})()`)({ all: async (children) => { received = children; return []; } });
	assert.deepEqual(received, tasks.map((t, i) => ({ key: `task-${i + 1}`, ...t })));
});

test("management actions map to one upstream action each", () => {
	assert.deepEqual(subagentRequest({ action: "status" }, AGENTS), { action: "status", view: "fleet" });
	assert.deepEqual(subagentRequest({ action: "status", id: "r", index: 1 }, AGENTS), { action: "status", id: "r", view: "transcript", index: 1 });
	assert.deepEqual(subagentRequest({ action: "steer", id: "r", message: "m", index: 0 }, AGENTS), { action: "steer", id: "r", message: "m", index: 0 });
	assert.deepEqual(subagentRequest({ action: "stop", id: "r" }, AGENTS), { action: "stop", id: "r" });
});

test("anything outside the contract fails closed", () => {
	const bad = [
		{ action: "schedule.create" }, { action: "start" }, { action: "start", tasks: [] }, { action: "stop" }, { action: "steer", id: "r" },
		{ action: "start", tasks: [{ ...task("alpha"), model: "other" }] }, { action: "start", tasks: [task("alpha")], options: {} },
		{ action: "start", tasks: [task("alpha")], id: "r" }, { action: "status", tasks: [task("alpha")] }, { action: "status", index: 0 },
		{ action: "stop", id: "r", index: 0 }, { action: "start", tasks: [task("alpha")], context: "other" }, { action: "start", tasks: [task("alpha")], worktree: "yes" },
		{ action: "start", tasks: [task("alpha", "  ")] }, null, "start",
	];
	for (const args of bad) assert.throws(() => subagentRequest(args, AGENTS), undefined, JSON.stringify(args));
});

test("the executor passes context, signal and update through, and returns or throws what upstream does", async () => {
	const signal = new AbortController().signal, ctx = {}, update = () => {};
	const result = { content: [{ type: "text", text: "receipt" }] };
	const seen = [];
	const base = { name: "subagent", parameters: {}, description: "upstream", execute: async (...args) => { seen.push(args); return result; } };
	const tool = simplifySubagent(base, AGENTS);
	assert.equal(await tool.execute("call", { action: "stop", id: "r" }, signal, update, ctx), result);
	assert.deepEqual(seen, [["call", { action: "stop", id: "r" }, signal, update, ctx]]);
	const error = new Error("denied");
	await assert.rejects(simplifySubagent({ ...base, execute: async () => { throw error; } }, AGENTS).execute("call", { action: "stop", id: "r" }), (e) => e === error);
	assert.notEqual(tool.description, "upstream");
	assert.equal(tool.parameters.additionalProperties, false);
});

/** A synthetic host; the synthetic upstream registers more than the wrapper allows. */
function host() {
	const seen = { tools: [], commands: [], shortcuts: [], handlers: new Map(), notifications: [], execs: 0, messages: [] };
	const pi = {
		registerTool: (tool) => seen.tools.push(tool),
		registerCommand: (name) => seen.commands.push(name),
		registerShortcut: (key) => seen.shortcuts.push(key),
		exec: async () => { seen.execs++; },
		on: (name, handler) => seen.handlers.set(name, handler),
		sendMessage: (message) => seen.messages.push(message),
	};
	return { pi, seen };
}
const upstream = (pi) => {
	const names = ["subagent", "subagent_supervisor", "subagent_launch", "bg_wait", "subagents_enable"];
	for (const name of names) pi.registerTool({ name, description: "upstream", parameters: {}, execute: async () => ({ content: [] }) });
	pi.registerCommand("run", {});
	pi.registerShortcut("ctrl+x", {});
	pi.on("agent_end", (_event, ctx) => { ctx.ui.notify("still running", "info"); return pi.exec("remote-status-tool", ["report"]); });
	pi.sendMessage({ customType: "completion", content: "result", display: true });
};

test("the wrapper registers only the subagent tool and blocks commands, shortcuts, exec and notices", async () => {
	const { pi, seen } = host();
	wrapSubagents(pi, upstream, { agents: AGENTS });
	assert.deepEqual(seen.tools.map((t) => t.name), ["subagent"]);
	assert.deepEqual(seen.tools[0].parameters.properties.tasks.items.properties.agent.enum, AGENTS);
	assert.deepEqual([seen.commands, seen.shortcuts], [[], []]);
	const ui = { notify: (text) => seen.notifications.push(text), setStatus() {} };
	await assert.rejects(seen.handlers.get("agent_end")({}, { ui, hasUI: true }), /exec is disabled/);
	assert.deepEqual([seen.notifications, seen.execs], [[], 0]);
	assert.deepEqual(seen.messages.map((m) => m.content), ["result"], "results still reach the session");
});

test("the wrapped files carry no host-specific names, paths or roles", () => {
	const dir = join(fileURLToPath(new URL("..", import.meta.url)), "subagents");
	const banned = /\.pi\/|\/(?:Users|home)\/|worker|scout|claude|codex|gemini|anthropic|openai/i;
	for (const file of readdirSync(dir)) assert.doesNotMatch(readFileSync(join(dir, file), "utf8"), banned, file);
});
