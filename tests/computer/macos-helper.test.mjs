// @area tools @speed commit
import assert from "node:assert/strict";
import test from "node:test";
import { verifyInstalledHelper } from "../../plugins/computer/macos-helper.ts";

const app = "/scratch/Applications/pi-computer-use.app";
const signal = new AbortController().signal;
test("missing or non-executable helper fails without invoking any command", async () => {
  await assert.rejects(verifyInstalledHelper(signal, { app, executable: async () => false, verify: () => assert.fail("no command expected") }), /No helper was installed or changed/);
});

test("installed helper must pass strict signature verification with the existing bundle ID", async () => {
  const calls = [];
  const executable = async path => { assert.equal(path, `${app}/Contents/MacOS/bridge`); return true; };
  await verifyInstalledHelper(signal, { app, executable, verify: (...args) => calls.push(args) });
  assert.deepEqual(calls, [["/usr/bin/codesign", ["--verify", "--strict", "-R", 'identifier "com.injaneity.pi-computer-use"', app], 60_000, signal]]);
  await assert.rejects(verifyInstalledHelper(signal, { app, executable, verify: async () => { throw Error("invalid signature"); } }), /invalid signature/);
});

test("cancelled verification does not access the filesystem or start a process", async () => {
  const never = () => assert.fail("cancelled");
  await assert.rejects(verifyInstalledHelper(AbortSignal.abort(), { app, executable: never, verify: never }), /aborted/i);
});

test("confirmation denies absent UI, offline veto, rejection, cancellation and a veto while awaiting", async () => {
  const { confirmComputerAction } = await import("../../plugins/computer/index.ts");
  const accept = async () => true;
  const ctx = { hasUI: true, mode: "tui", ui: { confirm: accept } };
  assert.equal(await confirmComputerAction({ ...ctx, hasUI: false, ui: { confirm: () => assert.fail("no UI") } }, () => undefined, "sample"), false);
  assert.equal(await confirmComputerAction({ ...ctx, ui: { confirm: () => assert.fail("offline") } }, () => false, "sample"), false);
  assert.equal(await confirmComputerAction({ ...ctx, ui: { confirm: async () => false } }, () => true, "sample"), false);
  assert.equal(await confirmComputerAction(ctx, () => true, "sample", AbortSignal.abort()), false);
  let online = true;
  assert.equal(await confirmComputerAction({ ...ctx, ui: { confirm: async () => { online = false; return true; } } }, () => online, "sample"), false);
  assert.equal(await confirmComputerAction(ctx, () => undefined, "sample"), true);
});

test("a script must be approved before any permission lookup or execution", async () => {
  const { default: register } = await import("../../plugins/computer/index.ts");
  let tool, calls=0, prompts=0;
  register({ events: { on(){},emit(){} }, on(){}, registerTool(t){ tool=t; }, exec(){ calls++; throw Error("unexpected"); } }, {backend:{}});
  const ctx={hasUI:true,mode:"tui",ui:{confirm:async (_title,body)=>{prompts++;assert.match(body,/return 42/);return false;}}};
  const result=await tool.execute("fixture",{script:"return 42"},undefined,undefined,ctx);
  assert.equal(calls,0);
  assert.equal(prompts,1);
  assert.equal(result.isError,true);
});

test("question without local UI cannot pick a default answer", async () => {
  const { askQuestion } = await import("../../plugins/shared/ask-question.ts");
  const events = { emit() {}, on() { assert.fail("must not open a picker"); } };
  const result = await askQuestion(events, "sample", { question: "Continue?", options: [{ label: "Yes" }] }, { hasUI: false });
  assert.deepEqual(result, { result: null, offline: false });
});
