import assert from 'node:assert/strict';
import test from 'node:test';
import roles, { registerModelRoles } from '../model-roles/index.ts';
import context from '../context/index.ts';
import { provider, workspace } from './fixtures/pi.mjs';

const follow = '/follow-model-role review';
const first = 'large', second = 'nested/second';
const initial = { review: [`${provider}/small`, `${provider}/${second}:low`, `${provider}/${first}:high`] };
const reordered = { review: [`${provider}/${first}:medium`, `${provider}/${second}:high`] };
const scope = [first, second];

test('real commands apply scoped order and effort; another session follows edits, not manual pins', async t => {
  const { write, open } = workspace(t);
  write('models.yaml', initial);
  write('context-cap.json', { default: 64_000, overrides: { [`${provider}/${second}`]: 80_000 } });
  const a = await open({ extensions: [roles, context], scope });
  const b = await open({ extensions: [context, roles], scope });
  for (const { session, calls, errors } of [a, b]) {
    assert.equal(session.model.id, first);
    await session.prompt(follow);
    assert.deepEqual(errors, []);
    assert.deepEqual(calls, []);
    assert.equal(session.model.id, second);
    assert.equal(session.model.contextWindow, 80_000);
    assert.equal(session.thinkingLevel, 'low');
  }
  await b.session.setModel(b.get('small'));
  write('models.yaml', reordered);
  await a.session.prompt('check edit');
  await b.session.prompt('check manual model');
  assert.deepEqual(a.calls, [{ id: first, window: 64_000 }]);
  assert.equal(a.session.thinkingLevel, 'medium');
  assert.deepEqual(b.calls, [{ id: 'small', window: 48_000 }]);
  await b.session.prompt(follow);
  assert.equal(b.session.model.id, first);
  b.session.setThinkingLevel('low');
  write('models.yaml', { review: [`${provider}/${second}:high`] });
  await b.session.prompt('check manual effort');
  assert.equal(b.session.thinkingLevel, 'low');
  assert.equal(b.session.model.id, second);
  await a.session.prompt('/follow-model-role off');
  await a.session.prompt('not following');
  assert.equal(a.session.model.id, first);
  assert.equal(a.calls.length, 2);
  assert.equal(b.calls.length, 2);
  assert.deepEqual([...a.errors, ...b.errors], []);
});

test('injected availability and order decide across providers without probing or replay', async t => {
  const { write, open } = workspace(t);
  const seen = [];
  let blocked = provider;
  const options = {
    limit: 2,
    isAvailable: ref => { seen.push(ref.provider); return ref.provider !== blocked; },
  };
  write('models.yaml', { review: [`${provider}/large:medium`, 'alternate/nested/second:low'] });
  const { session, calls, errors } = await open({ extensions: [pi => registerModelRoles(pi, options)], follow: 'review' });
  assert.equal(session.model.provider, 'alternate');
  assert.equal(session.thinkingLevel, 'low');
  assert.deepEqual(seen, [provider, 'alternate']);
  assert.deepEqual(calls, []);
  blocked = 'alternate';
  await session.prompt('send once');
  assert.deepEqual(calls.map(c => c.id), [first]);
  assert.equal(session.model.provider, provider);
  assert.equal(session.thinkingLevel, 'medium');
  assert.deepEqual(errors, []);
});

test('following cannot send to an unrelated model after the candidate budget is exhausted', async t => {
  const { write, open } = workspace(t);
  write('models.yaml', initial);
  const seen = [];
  const options = { limit: 1, isAvailable: ref => { seen.push(ref.id); return ref.id === first; } };
  const { session, calls, notices } = await open({ extensions: [pi => registerModelRoles(pi, options)], scope, follow: 'review' });
  assert.deepEqual(seen, [second]);
  await session.prompt('must not send');
  assert.deepEqual(calls, []);
  assert.ok(notices.length);
  assert.ok(!seen.includes(first));
});

test('model list absence, explicit empty policy and unmatched patterns stay distinct', async t => {
  const { write, open } = workspace(t);
  write('models.yaml', initial);
  for (const [enabledModels, emptyScope, expected] of [
    [undefined, 'none', 'small'], [[], 'none', first], [[], 'all', 'small'], [['missing/id'], 'all', first],
  ]) {
    const { session, calls, errors } = await open({
      extensions: [pi => registerModelRoles(pi, { emptyScope })],
      settings: { enabledModels },
    });
    await session.prompt('/use-model-role review');
    assert.equal(session.model.id, expected, JSON.stringify({ enabledModels, emptyScope }));
    assert.deepEqual(errors, []);
    assert.deepEqual(calls, []);
  }
});

test('a manual pick stays pinned after a failed selection; follow never silently replays a prompt', async t => {
  const { write, open } = workspace(t);
  write('models.yaml', initial);
  let available = true;
  const { session, calls, get, errors } = await open({
    extensions: [pi => registerModelRoles(pi, { isAvailable: () => available })], scope, follow: 'review',
  });
  assert.equal(session.model.id, second);
  available = false;
  await session.prompt('blocked');
  assert.deepEqual(calls, []);
  await session.setModel(get('small'));
  available = true;
  await session.prompt('pinned');
  assert.deepEqual(calls.map(c => c.id), ['small']);
  assert.deepEqual(errors, []);
});

test('invalid startup choice cannot silently submit a prompt to the default provider', async t => {
  const { open } = workspace(t);
  const { session, calls, notices } = await open({ extensions: [roles], follow: 'not a role' });
  await session.prompt('must not send');
  assert.deepEqual(calls, []);
  assert.ok(notices.some(n => /role/i.test(n.text)));
  await session.prompt('/follow-model-role off');
  await session.prompt('manual');
  assert.equal(calls.length, 1);
});

test('resuming a branch restores follow state but not a different role or effort', async t => {
  const { write, open } = workspace(t);
  write('models.yaml', initial);
  const a = await open({ extensions: [roles], scope });
  await a.session.prompt(follow);
  await a.session.prompt('save state');
  a.session.dispose();
  write('models.yaml', reordered);
  const b = await open({ extensions: [roles], scope, manager: a.manager, initial: null });
  assert.deepEqual(b.errors, []);
  assert.deepEqual(b.calls, []);
  assert.equal(b.session.model.id, first);
  assert.equal(b.session.thinkingLevel, 'medium');
});

test('Pi editor saves an ordered list and effort, and exposes only scoped choices', async t => {
  const { write, open } = workspace(t);
  write('models.yaml', { review: [`${provider}/large`] });
  const steps = ['Add', `${provider}/${second}`, `2. ${provider}/${second}`, 'Move up', `1. ${provider}/${second}`, 'Effort', 'low', 'Save'];
  const select = async (_title, choices) => {
    assert.ok(!choices.includes(`${provider}/small`));
    const next = steps.shift();
    assert.ok(choices.includes(next));
    return next;
  };
  const { session, calls, errors } = await open({ extensions: [roles], scope, select });
  await session.prompt('/model-roles review');
  assert.deepEqual(steps, []);
  await session.prompt('/use-model-role review');
  assert.equal(session.model.id, second);
  assert.equal(session.thinkingLevel, 'low');
  assert.deepEqual(calls, []);
  assert.deepEqual(errors, []);
});

test('a propagated switch to a smaller model takes effect before compaction preflight', async t => {
  const { write, open } = workspace(t);
  write('models.yaml', initial);
  const cap = 64_000;
  write('context-cap.json', { default: cap, overrides: { [`${provider}/${second}`]: 96_000 } });
  const { session, calls, compactions, errors, manager } = await open({
    extensions: [context, roles], scope, tokens: [cap - 1],
    settings: { compaction: { enabled: true, reserveTokens: 8000, keepRecentTokens: 1 } },
  });
  await session.prompt(follow);
  await session.prompt('initial');
  assert.deepEqual(compactions, []);
  write('models.yaml', reordered);
  await session.prompt('smaller');
  assert.deepEqual(errors, []);
  assert.equal(session.model.id, first);
  assert.equal(session.thinkingLevel, 'medium');
  assert.deepEqual(compactions, ['threshold']);
  assert.deepEqual(calls.at(-1), { id: first, window: cap });
  const branch = manager.getBranch();
  const summary = branch.findIndex(e => e.type === 'compaction');
  assert.ok(summary >= 0 && summary < branch.findLastIndex(e => e.type === 'message' && e.message.role === 'user'));
});

test('one-time selection stays one-time across subsequent requests', async t => {
  const { write, open } = workspace(t);
  write('models.yaml', initial);
  const { session, calls, errors } = await open({ extensions: [roles], scope });
  await session.prompt('/use-model-role review');
  assert.equal(session.model.id, second);
  assert.equal(session.thinkingLevel, 'low');
  write('models.yaml', reordered);
  await session.prompt('unchanged');
  assert.deepEqual(calls.map(c => c.id), [second]);
  assert.deepEqual(errors, []);
});
