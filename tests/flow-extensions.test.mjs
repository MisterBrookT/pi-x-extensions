import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync, mkdirSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {spawnSync} from 'node:child_process';

test('isolated Pi loads every entrypoint with and without provider aliases', t => {
 const paths = JSON.parse(readFileSync('extensions.json'));
 assert.equal(new Set(paths).size,26);
 assert.equal(paths.length,26);
 assert.equal(JSON.parse(readFileSync('package.json')).pi,undefined);
 for (const aliases of ['0','1']) {
  const root=mkdtempSync(join(tmpdir(),'pi-extensions-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const agent=join(root,'agent');
  mkdirSync(agent);
  const p=spawnSync(process.execPath,[resolve('tests/fixtures/load-extensions.mjs')],{
   env:{HOME:root,PATH:process.env.PATH,TMPDIR:root,PI_CODING_AGENT_DIR:agent,PI_OFFLINE:'1',SUBAGENT_ALLOWED_AGENTS:'example',TEST_ALIASES:aliases,SHELL:'/bin/sh'},
   encoding:'utf8',timeout:90_000,
  });
  assert.ifError(p.error);
  assert.equal(p.status,0,p.stdout+p.stderr);
  assert.match(p.stdout,/26 modules bound together/);
 }
});
