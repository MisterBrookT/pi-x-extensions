import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readMode } from "../../plugins/mermaid/index.ts";

test("Mermaid reads the public Pi agent directory and native project override", t => {
  const root = mkdtempSync(join(tmpdir(), "mermaid-settings-"));
  const agent = join(root, "agent"), cwd = join(root, "project");
  const old = process.env.PI_CODING_AGENT_DIR;
  t.after(() => { if (old === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = old; rmSync(root, { recursive: true, force: true }); });
  process.env.PI_CODING_AGENT_DIR = agent;
  mkdirSync(agent);
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(join(agent, "settings.json"), '{"markdown":{"mermaid":"off"}}');
  assert.equal(readMode(cwd), "off");
  writeFileSync(join(cwd, ".pi/settings.json"), '{"markdown":{"mermaid":"final"}}');
  assert.equal(readMode(cwd), "final");
});
