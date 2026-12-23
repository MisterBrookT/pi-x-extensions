import assert from "node:assert/strict";
import test from "node:test";
import { devSections, devSummary } from "../../plugins/health/dev.ts";
test("no configured repos means the local view is off", () => {
  assert.match(devSections(undefined)[0].lines[0], /knobs.dev.repos/);
  assert.match(devSummary(undefined).text, /not configured/);
});

test("an explicit repository shows only its cached row", () => {
  const repos = [{ name: "chosen", slug: "example/chosen" }];
  const cache = { at: 0, repos: { unrelated: { runs: [], prs: [], commits: [] } } };
  assert.deepEqual(devSections(cache, 0, repos)[0].table.link, ["chosen"]);
  assert.match(devSections(cache, 0)[0].lines[0], /No repositories/);
});

test('health cannot index or report sessions until explicitly opted in', async t => {
  const { existsSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { indexAll, indexFile, rowsSince } = await import('../../plugins/health/time-store.ts');
  const { reportText } = await import('../../plugins/health/report.ts');
  const { indexFile: indexHistory } = await import('../../plugins/history/store.ts');
  const { fileWarned, isUserText } = await import('../../plugins/health/rules.ts');
  const dir = mkdtempSync(join(tmpdir(),'health-scope-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  for (const k of ['PI_CODING_AGENT_DIR','PHI_HISTORY_ALL','PHI_HISTORY_DB','PHI_SESSIONS_DIR']) {
    const old = process.env[k]; delete process.env[k];
    t.after(() => { if (old === undefined) delete process.env[k]; else process.env[k] = old; });
  }
  process.env.PI_CODING_AGENT_DIR = dir;
  process.env.PHI_HISTORY_DB = join(dir,'explicit.db');
  process.env.PHI_SESSIONS_DIR = dir;
  const file = join(dir,'synthetic.jsonl');
  writeFileSync(file, JSON.stringify({type:'message',id:'msg',timestamp:new Date().toISOString(),message:{role:'user',content:'synthetic message'}})+'\n');
  assert.equal(indexAll(),0);
  assert.equal(indexFile(file),0);
  assert.deepEqual(rowsSince(0),[]);
  assert.match(reportText(),/disabled/);
  assert.equal(existsSync(process.env.PHI_HISTORY_DB),false);
  assert.equal(isUserText('synthetic message'),true);
  assert.ok(fileWarned());
  process.env.PHI_HISTORY_ALL = '1';
  indexHistory(file);
  indexAll();
  assert.doesNotMatch(reportText(),/disabled/);
  assert.equal(existsSync(process.env.PHI_HISTORY_DB),true);
  process.env.PHI_HISTORY_ALL = '0';
  assert.match(reportText(),/disabled/);
});
