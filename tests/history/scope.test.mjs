import assert from "node:assert/strict";
import test from "node:test";
import registerHistory from "../../plugins/history/index.ts";
import registerImage from "../../plugins/image-gen/index.ts";
import registerBtw from "../../plugins/btw/index.ts";
test("provider calls and cross-session history are unavailable by default", async () => {
  delete process.env.PHI_HISTORY_ALL;
  delete process.env.PHI_IMAGE_ENABLE;
  delete process.env.PHI_BTW_ENABLE;
  const tools = new Map(), commands = new Map();
  const pi = { on() {}, registerTool: t => tools.set(t.name, t), registerCommand: (n, c) => commands.set(n, c) };
  registerHistory(pi); registerImage(pi, () => assert.fail("provider called")); registerBtw(pi);
  const ctx = { sessionManager: { getSessionFile: () => undefined }, hasUI: true, ui: { notify: () => {} } };
  assert.match((await tools.get("history_search").execute("", { query: "sample", session: "all" }, null, null, ctx)).content[0].text, /disabled/);
  assert.match((await tools.get("history_search").execute("", { query: "sample" }, null, null, ctx)).content[0].text, /No saved/);
  assert.match((await tools.get("history_read").execute("", { id: "other" }, null, null, ctx)).content[0].text, /No saved/);
  assert.match((await tools.get("generate_image").execute("", {})).content[0].text, /disabled/);
  await commands.get("btw").handler("sample", ctx);
});

test("history stays in its selected profile even when cross-session search is on", async t => {
  const { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { historyDbPath, sessionsDir } = await import('../../plugins/history/store.ts');
  const { imageOutDir } = await import('../../plugins/image-gen/index.ts');
  const root = mkdtempSync(join(tmpdir(), 'profile-history-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const k of ['PI_CODING_AGENT_DIR','PHI_HISTORY_ALL','PHI_HISTORY_DB','PHI_SESSIONS_DIR','PHI_HOME','PHI_IMAGE_DIR']) {
    const old = process.env[k]; delete process.env[k];
    t.after(() => { if (old === undefined) delete process.env[k]; else process.env[k] = old; });
  }
  const a = join(root, 'a'), b = join(root, 'b');
  for (const [profile, text] of [[a,'sample first'], [b,'sample second']]) {
    mkdirSync(join(profile, 'sessions'), { recursive: true });
    writeFileSync(join(profile, 'sessions', 'chat.jsonl'), JSON.stringify({ type:'message', id:'msg', timestamp: new Date().toISOString(), message:{ role:'user', content:text } }) + '\n');
  }
  process.env.PI_CODING_AGENT_DIR = a;
  process.env.PHI_HISTORY_ALL = '1';
  assert.equal(historyDbPath(), join(a, 'history.db'));
  assert.equal(imageOutDir(), join(a,'artifacts','images'));
  const tools = new Map();
  registerHistory({ on() {}, registerTool: x => tools.set(x.name,x) });
  const search = () => tools.get('history_search').execute('', { query:'sample', session:'all' });
  assert.match((await search()).content[0].text,/sample first/);
  assert.doesNotMatch((await search()).content[0].text,/sample second/);
  assert.equal(existsSync(join(b,'history.db')), false);
  process.env.PHI_SESSIONS_DIR = join(b,'sessions');
  process.env.PHI_HOME = join(root,'explicit-home');
  assert.equal(historyDbPath(), join(root,'explicit-home','history.db'));
  process.env.PHI_HISTORY_DB = join(root,'explicit.db');
  process.env.PHI_IMAGE_DIR = join(root,'pictures');
  assert.equal(sessionsDir(), join(b,'sessions'));
  assert.equal(imageOutDir(), join(root,'pictures'));
  assert.match((await search()).content[0].text,/sample second/);
  assert.equal(existsSync(process.env.PHI_HISTORY_DB), true);
});
