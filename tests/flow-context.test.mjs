import assert from 'node:assert/strict';
import test from 'node:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import context from '../context/index.ts';
import { nativeWindow, provider, workspace } from './fixtures/pi.mjs';

const file = 'context-cap.json';
const first = 64_000, second = 80_000;
const overrideKey = `${provider}/nested/second`;
const policy = { default: first, overrides: { [overrideKey]: second } };

test('session clone changes the real Pi window without changing catalog, defaults or effort', async t => {
  const { open, write, agentDir } = workspace(t);
  write(file, policy);
  const { session, get, calls, errors, settingsManager } = await open({ extensions: [context], settings: { defaultThinkingLevel: 'low' } });
  assert.deepEqual(errors, []);
  assert.equal(session.getContextUsage().contextWindow, first);
  assert.equal(session.thinkingLevel, 'high');
  assert.equal(get('large').contextWindow, nativeWindow);
  await session.setModel(get('nested/second'));
  assert.equal(session.model.contextWindow, second);
  assert.equal(session.thinkingLevel, 'low');
  await session.setModel(get('small'));
  assert.equal(session.model.contextWindow, get('small').contextWindow);
  assert.equal(settingsManager.getDefaultThinkingLevel(), 'low');
  assert.equal(settingsManager.getDefaultModel(), undefined);
  assert.deepEqual(calls, []);
  await session.setModel(get('large'));
  write(file, '{');
  await session.prompt('test invalid file');
  assert.equal(session.model.contextWindow, first);
  write(file, { default: second });
  await session.prompt('test raised limit');
  assert.equal(session.model.contextWindow, second);
  rmSync(join(agentDir, file));
  await session.prompt('restore');
  assert.deepEqual(calls.map(c => c.window), [first, second, nativeWindow]);
  assert.deepEqual(errors, []);
});

test('native threshold compaction uses the capped window and Pi budget', async t => {
  const { open, write } = workspace(t);
  write(file, policy);
  const reserve = 8000;
  const { session, manager, compactions, errors, calls } = await open({
    extensions: [context], settings: { compaction: { enabled: true, reserveTokens: reserve, keepRecentTokens: 1 } },
    tokens: [first - reserve - 2, first - reserve + 1],
  });
  await session.prompt('below');
  assert.deepEqual(compactions, []);
  await session.prompt('above');
  assert.deepEqual(errors, []);
  assert.deepEqual(compactions, ['threshold']);
  assert.ok(manager.getBranch().some(e => e.type === 'compaction'));
  // keepRecentTokens=1 splits the turn. Pi summarizes the history and turn prefix separately.
  assert.equal(calls.length, 4, 'two user requests and two native split-turn summaries');
  assert.equal(session.getContextUsage().contextWindow, first);
});

test('switching to a smaller cap defers compaction until the next authorized prompt', async t => {
  const { open, write } = workspace(t);
  write(file, policy);
  const { session, calls, compactions, get, manager, errors } = await open({
    extensions: [context], initial: 'nested/second', tokens: [first - 1],
    settings: { compaction: { enabled: true, reserveTokens: 8000, keepRecentTokens: 1 } },
  });
  await session.prompt('first');
  assert.equal(calls.length, 1);
  await session.setModel(get('large'));
  assert.equal(session.getContextUsage().contextWindow, first);
  assert.equal(calls.length, 1, 'selection never asks for a summary');
  await session.prompt('next');
  assert.deepEqual(compactions, ['threshold']);
  const branch = manager.getBranch();
  const compacted = branch.findIndex(e => e.type === 'compaction');
  const lastInput = branch.findLastIndex(e => e.type === 'message' && e.message.role === 'user');
  assert.ok(compacted >= 0 && compacted < lastInput, 'native preflight precedes the next input');
  assert.deepEqual(errors, []);
});

test('same-ID reselection recovers on input, disabled compaction stays disabled', async t => {
  const { open, write } = workspace(t);
  write(file, policy);
  const { session, get, calls, compactions } = await open({
    extensions: [context], tokens: [first - 1], settings: { compaction: { enabled: false } },
  });
  await session.setModel(get('large'));
  await session.prompt('first');
  await session.prompt('second');
  assert.deepEqual(calls.map(c => c.window), [first, first]);
  assert.deepEqual(compactions, []);
});

test('no file means no intervention; per-model reserve + keep cannot consume a capped window', async t => {
  const { open, write } = workspace(t);
  const { session, calls, get, notices } = await open({ extensions: [context], settings: {
    compaction: { modelOverrides: { [overrideKey]: { reserveTokens: 40_000, keepRecentTokens: 40_000 } } },
  } });
  assert.equal(session.model.contextWindow, nativeWindow);
  write(file, policy);
  await session.setModel(get('nested/second'));
  assert.equal(session.model.contextWindow, nativeWindow);
  assert.ok(notices.some(n => /compaction/.test(n.text)));
  assert.deepEqual(calls, []);
});
