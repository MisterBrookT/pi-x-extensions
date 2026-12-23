import assert from "node:assert/strict";
import test from "node:test";
import { fixedName } from "../../plugins/chat/chat.ts";

test("only an exact host opt-in reserves a session name", t => {
  const keys = ["PHI_CHAT_FIXED_SESSION", "PHI_CHAT_FIXED_NAME"];
  const prior = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, i) => { if (prior[i] === undefined) delete process.env[key]; else process.env[key] = prior[i]; }));
  keys.forEach(key => delete process.env[key]);
  assert.equal(fixedName("sample-learn"), undefined);
  process.env.PHI_CHAT_FIXED_SESSION = "sample-learn";
  process.env.PHI_CHAT_FIXED_NAME = "review";
  assert.equal(fixedName("sample-learn"), "review");
  assert.equal(fixedName("another-learn"), undefined);
});
