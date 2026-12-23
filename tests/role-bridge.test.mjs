import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RoleStore } from '../model-roles/store.ts';
import { launchModelPinned, pickForRole, readRoleModels, roleModelsEnabled } from '../plugins/shared/role-models.ts';

test('public store and adapter accept max/inherit, scope and per-call eligibility without fallback', t => {
  const dir = mkdtempSync(join(tmpdir(), 'portable-roles-'));
  const old = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => { if (old === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = old; rmSync(dir, { recursive: true, force: true }); });
  const store = new RoleStore(dir), a = { provider: 'example', id: 'a' }, b = { provider: 'example', id: 'b' };
  store.save('plain', [{ ...a, thinking: 'max' }, b]);
  assert.deepEqual(pickForRole('plain', [a, b]), { ...a, thinking: 'max' });
  assert.deepEqual(pickForRole('plain', [b]), b);
  assert.deepEqual(pickForRole('plain', [a, b], entry => entry.id === 'b'), b);
  assert.equal(pickForRole('plain', [a, b], () => false), undefined);
  assert.equal(pickForRole('plain', []), undefined);
  writeFileSync(store.file, 'plain: [example/b:inherit]\n');
  assert.deepEqual(pickForRole('plain', [b]), b);
  writeFileSync(store.file, 'plain: [');
  assert.match(readRoleModels().error, /Cannot read/);
  assert.deepEqual(readRoleModels().table, {});
  assert.equal(pickForRole('plain', [b]), undefined);
});

test('automatic role application requires opt-in and CLI model pins are detected', () => {
  assert.equal(roleModelsEnabled(), false);
  assert.equal(launchModelPinned(['pi', '--model=example/a']), true);
  assert.equal(launchModelPinned(['pi', '--model', 'example/a']), true);
  assert.equal(launchModelPinned(['pi']), false);
});
