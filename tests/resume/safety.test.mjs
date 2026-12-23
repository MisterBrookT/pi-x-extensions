import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import resume from "../../plugins/resume/index.ts";

const tick = () => new Promise(resolve => setTimeout(resolve, 5));
function harness(t, enabled = true) {
  const dir = mkdtempSync(join(tmpdir(), "resume-proof-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = { dir: process.env.PHI_RESUME_DIR, enabled: process.env.PHI_RESUME_ENABLE };
  process.env.PHI_RESUME_DIR = dir;
  if (enabled) process.env.PHI_RESUME_ENABLE = "1"; else delete process.env.PHI_RESUME_ENABLE;
  t.after(() => { for (const [key, value] of [["PHI_RESUME_DIR", old.dir], ["PHI_RESUME_ENABLE", old.enabled]]) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  const on = {}, sent = [], time = { now: 2_000_000 };
  resume({ on: (key, fn) => { on[key] = fn; }, sendMessage: (...args) => sent.push(args) }, { now: () => time.now });
  const ctx = id => ({ sessionManager: { getSessionId: () => id } });
  const event = (key, reason, id = "sample") => on[key]?.({ reason }, ctx(id));
  const busy = (id = "sample") => event("agent_start", undefined, id);
  return { dir, sent, time, event, busy };
}

test("resume is opt-in and only a busy reload enqueues once", async t => {
  const h = harness(t, false);
  h.busy(); h.event("session_shutdown", "reload"); h.event("session_start", "reload");
  await tick(); assert.equal(h.sent.length, 0);
});

test("only the same busy session can consume a marker and replay cannot send twice", async t => {
  const h = harness(t);
  h.busy(); h.event("session_shutdown", "reload", "other"); h.event("session_start", "reload", "other");
  h.busy(); h.event("session_shutdown", "reload"); h.event("session_shutdown", "reload");
  h.event("session_start", "reload"); await tick(); assert.equal(h.sent.length, 0);
  h.busy(); h.event("session_shutdown", "reload");
  h.event("session_start", "reload"); h.event("session_start", "reload");
  await tick(); assert.equal(h.sent.length, 1);
});

test("intentional lifecycle changes, bad markers and stale deferred work cannot send", async t => {
  const h = harness(t);
  for (const reason of ["quit", "fork", "new", "resume", "startup", undefined]) {
    h.busy(); h.event("session_shutdown", reason); h.event("session_start", "reload");
    h.busy(); h.event("session_shutdown", "reload"); h.event("session_start", reason);
  }
  for (const value of ["{", { id: "other", reason: "reload", at: h.time.now }, { id: "sample", reason: "reload", at: h.time.now + 1 }, { id: "sample", reason: "reload", at: 0 }]) {
    h.busy(); h.event("session_shutdown", "reload");
    const [file] = readdirSync(h.dir);
    writeFileSync(join(h.dir, file), typeof value === "string" ? value : JSON.stringify(value));
    h.event("session_start", "reload");
  }
  h.busy(); h.event("session_shutdown", "reload"); h.event("session_start", "reload"); h.event("session_start", "reload", "other");
  h.busy(); h.event("session_shutdown", "reload"); h.event("session_start", "reload"); h.time.now += 2_000_000;
  await tick(); assert.equal(h.sent.length, 0);
});
