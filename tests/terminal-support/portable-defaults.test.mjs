import test from "node:test";
import assert from "node:assert/strict";
import { closeOwnPaneLater } from "../../plugins/terminal-support/close-tab.ts";

test("pane close needs explicit opt-in", () => {
  const calls = [], run = (...args) => calls.push(args);
  assert.equal(closeOwnPaneLater("p_valid", "otty", run, {}), false);
  assert.equal(calls.length, 0);
  assert.equal(closeOwnPaneLater("p_valid", "otty", run, { PHI_OTTY_CLOSE_ON_QUIT: "1" }), true);
  assert.equal(calls.length, 1);
});
