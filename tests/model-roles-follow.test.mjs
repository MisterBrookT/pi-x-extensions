import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerModelRoles } from '../model-roles/index.ts';
import { RoleStore } from '../model-roles/store.ts';

const m = id => ({ provider: 'fixture', id });
const [a, b, c] = ['a', 'b', 'c'].map(m);

// A fake session: one model, one effort, one branch of custom entries. A model with the same id (a clone) is a model change
// in storage but emits no model_select, like Pi 1.10. Effort changes emit transient thinking events that are not used.
function session(t, { argv = [], models = [a, b, c], scoped = [], settings = {}, deny = new Set(), isAvailable, emptyScope, flag, dir, limit } = {}) {
  if (!dir) { dir = mkdtempSync(join(tmpdir(), 'role-follow-')); t.after(() => rmSync(dir, { recursive: true, force: true })); }
  const handlers = new Map(), commands = new Map(), entries = [], notes = [], sets = [];
  const s = { model: undefined, level: 'off', idle: true, entries, notes, sets, deny, dir };
  const pi = {
    on: (name, fn) => handlers.set(name, fn), registerCommand: (name, def) => commands.set(name, def), registerFlag() {},
    getFlag: () => flag, getSettings: () => settings, appendEntry: (customType, data) => entries.push({ type: 'custom', customType, data }),
    getThinkingLevel: () => s.level, setThinkingLevel: level => { s.level = level; },
    setModel: async model => { sets.push(`${model.provider}/${model.id}`); if (deny.has(model.id)) return false; s.model = { ...model }; return true; },
  };
  registerModelRoles(pi, { agentDir: dir, argv, isAvailable, emptyScope, limit });
  const ctx = {
    get model() { return s.model; }, hasUI: true, isIdle: () => s.idle, modelRegistry: { getAvailable: () => models },
    scopedModels: scoped.map(model => ({ model })), sessionManager: { getBranch: () => entries },
    ui: { notify: (text, kind) => notes.push([kind, text]) },
  };
  Object.assign(s, {
    ctx, store: new RoleStore(dir),
    emit: (name, event = {}) => handlers.get(name)?.(event, ctx),
    cmd: (name, args = '') => commands.get(name).handler(args, ctx),
    start: (reason = 'startup') => handlers.get('session_start')({ reason }, ctx),
    key: () => s.model && `${s.model.provider}/${s.model.id}`,
  });
  return s;
}

test('following is opt-in: nothing changes at start, input or settle until a role is followed', async t => {
  const s = session(t);
  s.store.save('worker', [b]);
  await s.start(); await s.emit('input'); await s.emit('agent_settled', { aborted: false });
  assert.deepEqual(s.sets, []); assert.deepEqual(s.entries, []);
});

test('following applies the role now and persists an immutable snapshot', async t => {
  const s = session(t);
  s.store.save('worker', [{ ...b, thinking: 'high' }, a]);
  await s.cmd('follow-model-role', 'worker');
  assert.equal(s.key(), 'fixture/b'); assert.equal(s.level, 'high');
  assert.equal(s.entries.length, 1);
  const saved = JSON.stringify(s.entries[0].data);
  s.store.save('worker', [a]);
  await s.emit('input'); // switches to a; state changes must not rewrite the old entry
  assert.equal(JSON.stringify(s.entries[0].data), saved);
  assert.equal(s.key(), 'fixture/a');
  assert.deepEqual(s.entries[0].data, { role: 'worker', modelPin: false, applied: { key: 'fixture/b', level: 'high' } });
});

test('two sessions sharing models.yaml both follow an edit at their next boundary', async t => {
  const one = session(t), two = session(t, { dir: one.dir });
  one.store.save('worker', [a]);
  await one.cmd('follow-model-role', 'worker'); await two.cmd('follow-model-role', 'worker');
  one.store.save('worker', [b, a]);
  await one.emit('agent_settled', { aborted: false }); await two.emit('input');
  assert.deepEqual([one.key(), two.key()], ['fixture/b', 'fixture/b']);
});

test('nothing changes mid-run, after Escape, or without extra setModel calls when already on the model', async t => {
  const s = session(t);
  s.store.save('worker', [a]);
  await s.cmd('follow-model-role', 'worker');
  s.store.save('worker', [b]);
  s.idle = false; await s.emit('input'); await s.emit('agent_settled', { aborted: false });
  s.idle = true; await s.emit('agent_settled', { aborted: true });
  assert.equal(s.key(), 'fixture/a');
  await s.emit('input'); const n = s.sets.length; await s.emit('input');
  assert.equal(s.sets.length, n);
});

test('a manual model pick pauses following; following again resumes', async t => {
  const s = session(t);
  s.store.save('worker', [a]);
  await s.cmd('follow-model-role', 'worker');
  s.model = { ...c }; // /model
  s.store.save('worker', [b]);
  await s.emit('input');
  assert.equal(s.key(), 'fixture/c');
  assert.equal(s.entries.at(-1).data.modelPin, true);
  await s.cmd('follow-model-role', 'worker');
  assert.equal(s.key(), 'fixture/b');
});

test('a manual effort pin is kept across later role switches, a same-id clone restoring effort is not a pin', async t => {
  const s = session(t);
  s.store.save('worker', [{ ...a, thinking: 'low' }]);
  await s.cmd('follow-model-role', 'worker');
  // Context cap: same-id clone and effort restored (transient change in between).
  s.model = { ...s.model }; s.level = 'off'; s.level = 'low';
  await s.emit('input');
  assert.equal(s.entries.at(-1).data.effortPin, undefined);
  s.level = 'max'; // manual
  s.store.save('worker', [{ ...b, thinking: 'low' }]);
  await s.emit('agent_settled', { aborted: false });
  assert.equal(s.key(), 'fixture/b'); assert.equal(s.level, 'max');
  assert.equal(s.entries.at(-1).data.effortPin, 'max');
});

test('fallback is bounded: unavailable, rejected and injected-unavailable entries are skipped in order', async t => {
  const s = session(t, { deny: new Set(['a']), isAvailable: ref => ref.id !== 'b' });
  s.store.save('worker', [a, b, c]);
  await s.cmd('use-model-role', 'worker');
  assert.equal(s.key(), 'fixture/c');
  assert.deepEqual(s.sets, ['fixture/a', 'fixture/c']);
  const limited = session(t, { deny: new Set(['a', 'b']), limit: 2 });
  limited.store.save('worker', [a, b, c]);
  await limited.cmd('use-model-role', 'worker');
  assert.equal(limited.key(), undefined); assert.match(limited.notes[0][1], /No selectable/);
  assert.deepEqual(limited.sets, ['fixture/a', 'fixture/b']);
});

test('invalid attempt limits cannot disable the bound', () => {
  for (const limit of [NaN, Infinity, 0, -1, 1.5]) {
    assert.throws(() => registerModelRoles({}, { limit }), /limit/);
  }
});

test('a command cannot change the model during a run', async t => {
  const s = session(t);
  s.store.save('worker', [b]);
  s.idle = false;
  await s.cmd('use-model-role', 'worker');
  assert.deepEqual(s.sets, []);
});

test('a thrown availability check skips a candidate without leaking provider details', async t => {
  const s = session(t, { isAvailable: ref => { if (ref.id === 'a') throw new Error('probe'); return true; } });
  s.store.save('worker', [a, b]);
  await s.cmd('use-model-role', 'worker');
  assert.equal(s.key(), 'fixture/b');
  assert.doesNotMatch(JSON.stringify(s.notes), /probe/);
});

test('exhausted following blocks the prompt, retries only on a later input, and persists nothing', async t => {
  const s = session(t);
  s.store.save('worker', [a]);
  await s.cmd('follow-model-role', 'worker');
  const stored = s.entries.length;
  s.deny.add('a'); s.store.save('worker', [b]); s.deny.add('b'); // nothing selectable
  assert.deepEqual(await s.emit('input'), { action: 'handled' });
  assert.match(s.notes.at(-1)[1], /Prompt not sent/);
  const tried = s.sets.length;
  await s.emit('agent_settled', { aborted: false }); await s.emit('session_tree');
  assert.equal(s.sets.length, tried); // settle and tree do not retry a failed selection
  s.deny.delete('b');
  assert.deepEqual(await s.emit('input'), { action: 'continue' });
  assert.equal(s.key(), 'fixture/b');
  assert.equal(s.entries.length, stored + 1);
});

test('a failed follow command leaves no state or entry', async t => {
  const s = session(t, { deny: new Set(['a']) });
  s.store.save('worker', [a]);
  await s.cmd('follow-model-role', 'worker');
  assert.deepEqual(s.entries, []);
  assert.deepEqual(await s.emit('input'), { action: 'continue' });
  await s.cmd('follow-model-role', 'missing');
  assert.deepEqual(s.entries, []);
});

test('off stops following and records it; resume restores the active branch state', async t => {
  const s = session(t);
  s.store.save('worker', [a]);
  await s.cmd('follow-model-role', 'worker');
  const resumed = session(t, { dir: s.dir });
  resumed.entries.push(...s.entries);
  await resumed.start('resume');
  assert.equal(resumed.key(), 'fixture/a');
  await s.cmd('follow-model-role', 'off');
  assert.equal(s.entries.at(-1).data.role, null);
  s.store.save('worker', [b]); await s.emit('input');
  assert.equal(s.key(), 'fixture/a');
  const off = session(t, { dir: s.dir }); off.entries.push(...s.entries);
  await off.start('resume'); assert.deepEqual(off.sets, []);
});

test('scope: empty native scope is all, explicit none is supported, a non-empty scope restricts', async t => {
  const all = session(t); all.store.save('worker', [a]);
  await all.cmd('use-model-role', 'worker'); assert.equal(all.key(), 'fixture/a');
  const absent = session(t, { emptyScope: 'none', dir: all.dir }); // no setting or flag: never denied
  await absent.cmd('use-model-role', 'worker'); assert.equal(absent.key(), 'fixture/a');
  const native = session(t, { settings: { enabledModels: [] }, dir: all.dir }); // explicit empty list: native all
  await native.cmd('use-model-role', 'worker'); assert.equal(native.key(), 'fixture/a');
  const none = session(t, { emptyScope: 'none', settings: { enabledModels: [] }, dir: all.dir });
  await none.cmd('use-model-role', 'worker'); assert.equal(none.key(), undefined);
  const cli = session(t, { emptyScope: 'none', argv: ['--models', ''], dir: all.dir });
  await cli.cmd('use-model-role', 'worker'); assert.equal(cli.key(), undefined);
  const scoped = session(t, { scoped: [b], settings: { enabledModels: ['fixture/b'] }, dir: all.dir });
  scoped.store.save('worker', [a, b]);
  await scoped.cmd('use-model-role', 'worker'); assert.equal(scoped.key(), 'fixture/b');
  const nomatch = session(t, { settings: { enabledModels: ['fixture/zzz'] }, dir: all.dir });
  await nomatch.cmd('use-model-role', 'worker'); assert.equal(nomatch.key(), undefined);
});

test('startup flag follows from the start; --model or --thinking pin their part; resume ignores the flag', async t => {
  const s = session(t, { flag: 'worker' });
  s.store.save('worker', [{ ...a, thinking: 'high' }]);
  await s.start();
  assert.equal(s.key(), 'fixture/a'); assert.equal(s.level, 'high');
  const pinned = session(t, { flag: 'worker', argv: ['--model', 'c'], dir: s.dir }); pinned.model = { ...c };
  await pinned.start(); assert.equal(pinned.key(), 'fixture/c'); assert.deepEqual(pinned.sets, []);
  const effort = session(t, { flag: 'worker', argv: ['--thinking=low'], dir: s.dir });
  await effort.start(); assert.equal(effort.key(), 'fixture/a'); assert.equal(effort.level, 'low');
  const resumed = session(t, { flag: 'worker', dir: s.dir });
  await resumed.start('resume'); assert.deepEqual(resumed.sets, []);
  const failing = session(t, { flag: 'worker', deny: new Set(['a']), dir: s.dir });
  await failing.start(); assert.deepEqual(failing.entries, []);
  assert.deepEqual(await failing.emit('input'), { action: 'handled' });
});

test('an invalid role file is reported once at a boundary and does not crash', async t => {
  const s = session(t);
  s.store.save('worker', [a]);
  await s.cmd('follow-model-role', 'worker');
  writeFileSync(s.store.file, 'worker: [fixture/a\n');
  assert.deepEqual(await s.emit('input'), { action: 'handled' });
  const first = s.notes.length;
  await s.emit('agent_settled', { aborted: false });
  assert.equal(s.notes.length, first);
});
