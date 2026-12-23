import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import registerSession, { folderProblem } from "../../plugins/session/index.ts";
import { registerCheckTool, sharedClock } from "../../plugins/shared/check-clock.ts";

test("standalone session registers one check and detaches its source", async () => {
  const handlers = {}, tools = [], timers = new Map(); let next = 0;
  const bus = new EventEmitter();
  const events = () => ({ on: bus.on.bind(bus), emit: bus.emit.bind(bus) });
  const pi = { on: (key, fn) => { handlers[key] = fn; }, events: events(), registerTool: tool => tools.push(tool), sendMessage: () => assert.fail("unsolicited wake") };
  const checks = sharedClock(pi, { timers: { setTimeout: fn => { timers.set(++next, fn); return next; }, clearTimeout: id => timers.delete(id) } });
  registerSession(pi, { board: () => [{ name: "sample" }], send() {} });
  registerCheckTool(pi, checks);
  registerCheckTool({ ...pi, events: events() }, checks);
  assert.equal(tools.filter(t => t.name === "check").length, 1);
  const ctx = { cwd: "/scratch", hasUI: false, sessionManager: { getSessionId: () => "sample-id", getEntries: () => [{ type: "custom", customType: "phi-session-started", data: { name: "sample", kind: "assigned", at: 1 } }] } };
  await handlers.session_start({}, ctx);
  assert.equal(timers.size, 0);
  assert.equal(checks.pick(1), true);
  assert.equal(timers.size, 1);
  handlers.session_shutdown();
  assert.equal(timers.size, 0);
  assert.equal(checks.pick(1), false);
});


test("plain sessions do not query the host and old folder exceptions are not implicit", async () => {
  const handlers = {}, tools = [];
  const pi = { on: (key, fn) => { handlers[key] = fn; }, events: { on() {}, emit(channel) { assert.notEqual(channel, "phi:services:query"); } }, registerTool: tool => tools.push(tool) };
  registerSession(pi);
  const ctx = { cwd: "/app", hasUI: false, sessionManager: { getSessionId: () => "plain-id", getEntries: () => [] } };
  await handlers.session_start({}, ctx);
  handlers.session_shutdown();
  const lead = { name: "owner", cwd: "/app" };
  assert.match(folderProblem("/external", lead, "task"), /outside/);
  assert.equal(folderProblem("/external", lead, "task", "/home", [{ cwd: "/external", lead: "owner" }]), undefined);
});
