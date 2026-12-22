import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePolicy, effectiveWindow, installCap } from '../context/cap.ts';

const native = { provider: 'test', id: 'nested/one:free', contextWindow: 128_000 };
const policy = parsePolicy(JSON.stringify({ default: 64_000, overrides: { 'test/nested/one:free': 96_000 } }));

test('an exact override replaces the default, never the native ceiling', () => {
  assert.equal(effectiveWindow(native, policy, {}), 96_000);
  assert.equal(effectiveWindow({ ...native, provider: 'other' }, policy, {}), 64_000);
  assert.equal(effectiveWindow({ ...native, contextWindow: 32_000 }, policy, {}), 32_000);
  assert.equal(effectiveWindow(native, undefined, {}), native.contextWindow);
  assert.equal(native.contextWindow, 128_000);
});

test('reject invalid config and unsafe compaction budgets explicitly', () => {
  for (const value of [null, {}, [], { default: 0 }, { default: 1.5 }, { default: '64000' },
    { default: 64_000, extra: true }, { default: 64_000, overrides: null },
    { default: 64_000, overrides: { test: 64_000 } }, { default: 64_000, overrides: { 'a/b': -1 } }]) {
    assert.throws(() => parsePolicy(JSON.stringify(value)));
  }
  assert.throws(() => effectiveWindow(native, policy, { reserveTokens: 90_000 }), /compaction/);
  assert.throws(() => effectiveWindow(native, policy, { modelOverrides: { 'test/nested/one:free': { keepRecentTokens: 90_000 } } }), /compaction/);
  assert.equal(effectiveWindow(native, policy, { enabled: false, reserveTokens: 100_000 }), 96_000);
});

test('virtual and unknown windows are left alone; an auth failure never leaks details or retries', async t => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'cap-'));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, 'context-cap.json'), JSON.stringify(policy));
  const hooks = new Map(), warnings = [];
  let attempts = 0;
  installCap({
    on: (event, handler) => hooks.set(event, handler),
    getSettings: () => ({}), getThinkingLevel: () => 'low',
    setModel: async () => { attempts++; throw new Error('test private detail'); },
  });
  const ctx = { ui: { notify: text => warnings.push(text) }, modelRegistry: { find: () => native } };
  for (const model of [{ ...native, api: 'pi-virtual' }, { ...native, contextWindow: 0 }, native]) {
    await hooks.get('model_select')({}, { ...ctx, model });
  }
  await hooks.get('input')({}, { ...ctx, model: native, isIdle: () => false });
  assert.equal(attempts, 1);
  assert.equal(warnings.length, 3);
  assert.doesNotMatch(warnings.join(' '), /test private detail/);
});
