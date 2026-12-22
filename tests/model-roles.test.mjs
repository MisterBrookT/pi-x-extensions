import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import register from '../model-roles/index.ts';
const { RoleStore } = await import('../model-roles/store.ts');
const { editRole, eligibleModels } = await import('../model-roles/editor.ts');
const a = { provider: 'fixture', id: 'one' }, b = { provider: 'fixture', id: 'team/two' }, excluded = { provider: 'fixture', id: 'outside' };

test('scoped additions, replacement, reorder and effort do not touch native settings', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'role-export-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new RoleStore(dir), settings = join(dir, 'settings.json');
  writeFileSync(settings, '{"enabledModels":["fixture/*"]}');
  writeFileSync(join(dir, 'models.yaml'), '# Keep this comment\nworker:\n  - fixture/outside\n');
  const available = eligibleModels([a, b, excluded], [{ model: a }, { model: b }], true);
  assert.deepEqual(available, [a, b]);
  assert.deepEqual(eligibleModels([a], [], true), []);
  assert.deepEqual(eligibleModels([a], [], false), [a]);
  const choices = ['1. fixture/outside', 'Replace', 'fixture/one', 'Add', 'fixture/team/two', '2. fixture/team/two', 'Move up', '1. fixture/team/two', 'Effort', 'high', 'Save'];
  await editRole({ select: async (_title, options) => { const next = choices.shift(); assert.ok(options.includes(next), `${next} not in ${options}`); return next; } }, store, 'worker', available);
  assert.deepEqual(store.read().worker, [{ ...b, thinking: 'high' }, a]);
  assert.match(readFileSync(join(dir, 'models.yaml'), 'utf8'), /# Keep this comment/);
  assert.equal(readFileSync(settings, 'utf8'), '{"enabledModels":["fixture/*"]}');
  store.save('worker', null);
  assert.deepEqual(store.read(), {});
});

test('colon IDs, including effort-like suffixes, round trip without selecting a different model', t => {
  const dir = mkdtempSync(join(tmpdir(), 'role-colon-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new RoleStore(dir);
  const refs = ['team/one:free', 'two:0', 'three:low', 'four:inherit'].map(id => ({ provider: 'fixture', id }));
  store.save('reviewer', refs);
  assert.deepEqual(store.read().reviewer, refs);
  const withEffort = refs.map(row => ({ ...row, thinking: 'max' }));
  store.save('reviewer', withEffort);
  assert.deepEqual(store.read().reviewer, withEffort);
  writeFileSync(store.file, 'reviewer: [fixture/one:free, fixture/two:0:high]\n');
  assert.deepEqual(store.read().reviewer, [{ provider: 'fixture', id: 'one:free' }, { ...refs[1], thinking: 'high' }]);
});

test('Save updates a linked table but refuses to overwrite a malformed target', t => {
  const dir = mkdtempSync(join(tmpdir(), 'role-link-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new RoleStore(dir), target = join(dir, 'linked.yaml');
  writeFileSync(target, 'other: [fixture/one]\n');
  symlinkSync('linked.yaml', store.file);
  store.save('reviewer', [b]);
  assert.equal(readlinkSync(store.file), 'linked.yaml');
  assert.deepEqual(store.read(), { other: [a], reviewer: [b] });
  const malformed = 'other: [fixture/one\n';
  writeFileSync(target, malformed);
  assert.throws(() => store.save('reviewer', null));
  assert.equal(readFileSync(target, 'utf8'), malformed);
});

test('empty Pi patterns are unscoped, unmatched patterns still restrict choices', async () => {
  const { hasScope } = await import('../model-roles/index.ts');
  assert.equal(hasScope([], []), false);
  assert.equal(hasScope(undefined, ['--models', '']), false);
  assert.equal(hasScope(['fixture/missing'], []), true);
  assert.equal(hasScope(undefined, ['--models', 'fixture/missing']), true);
  assert.equal(hasScope(undefined, ['--models=fixture/missing']), true);
});

test('role selection is explicit and leaves native defaults and manual picks alone', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'role-selection-'));
  const old = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (old === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = old;
    rmSync(dir, { recursive: true, force: true });
  });
  new RoleStore(dir).save('fixture-role', [excluded, { ...a, thinking: 'low' }]);
  const commands = new Map(), changes = [], errors = [];
  register({ on() {}, registerFlag() {}, registerCommand: (name, command) => commands.set(name, command), getSettings: () => ({ enabledModels: ['fixture/one'] }),
    setModel: async m => { changes.push(m); return true; }, setThinkingLevel: e => changes.push(e) });
  assert.deepEqual([...commands.keys()], ['model-roles', 'use-model-role', 'follow-model-role']);
  assert.deepEqual(changes, []);
  const ctx = { isIdle: () => true, modelRegistry: { getAvailable: () => [excluded, a] }, scopedModels: [{ model: a }], ui: { notify: text => errors.push(text) } };
  await commands.get('use-model-role').handler('fixture-role', ctx);
  assert.deepEqual(changes, [a, 'low']);
  assert.deepEqual(errors, []);
  await commands.get('use-model-role').handler('fixture-role', { ...ctx, scopedModels: [] });
  assert.match(errors[0], /No selectable model/);
  assert.deepEqual(changes, [a, 'low']);
});
