import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Socket } from 'node:net';
import test from 'node:test';
import { validateToolArguments } from '@earendil-works/pi-ai';
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SettingsManager,
  SessionManager,
} from '@earendil-works/pi-coding-agent';

test('load both entrypoints and use Pi dialogs, commands, compaction and branch restore offline', async (t) => {
  const blocked = [];
  const fail = () => {
    blocked.push('connection');
    throw new Error('offline test');
  };
  t.mock.method(Socket.prototype, 'connect', fail);
  t.mock.method(globalThis, 'fetch', fail);
  const cwd = mkdtempSync(join(tmpdir(), 'pi-dialog-'));
  const agentDir = join(cwd, 'agent');
  mkdirSync(agentDir);
  const old = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (old === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = old;
    rmSync(cwd, { recursive: true, force: true });
    assert.deepEqual(blocked, []);
  });
  const settingsManager = SettingsManager.inMemory();
  const sessionManager = SessionManager.inMemory(cwd);
  const runtime = await ModelRuntime.create({
    authPath: join(agentDir, 'auth.json'),
    modelsPath: null,
    modelsStorePath: join(agentDir, 'catalog'),
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noThemes: true,
    noContextFiles: true,
    noPromptTemplates: true,
    additionalExtensionPaths: ['todo', 'question'].map((name) =>
      fileURLToPath(new URL(`../${name}/index.ts`, import.meta.url)),
    ),
  });
  await resourceLoader.reload();
  const { extensions, errors } = resourceLoader.getExtensions();
  assert.deepEqual(errors, []);
  const tools = new Map(extensions.flatMap((e) => [...e.tools]));
  assert.deepEqual([...tools.keys()].sort(), ['question', 'update_plan']);
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    modelRuntime: runtime,
    sessionManager,
    settingsManager,
    resourceLoader,
    noTools: true,
  });
  t.after(() => session.dispose());
  const widgets = new Map(),
    notices = [],
    failures = [],
    replies = [1, 0, 0];
  await session.bindExtensions({
    mode: 'tui',
    onError: (e) => failures.push(e),
    uiContext: {
      setWidget: (k, v) => widgets.set(k, v),
      notify: (s) => notices.push(s),
      select: async (_title, options) => options[replies.shift()],
      input: async () => 'typed choice',
    },
  });
  const runner = session.extensionRunner;
  assert.deepEqual(session.getActiveToolNames().sort(), ['question', 'update_plan']);
  const run = async (name, id, input) => {
    const def = tools.get(name).definition;
    const args = validateToolArguments(def, { type: 'toolCall', name, id, arguments: input });
    const signal = new AbortController().signal;
    const result = await def.execute(id, args, signal, undefined, runner.createToolContext(id, signal));
    sessionManager.appendMessage({
      role: 'toolResult',
      toolName: name,
      toolCallId: id,
      isError: false,
      ...result,
      timestamp: Date.now(),
    });
    return result;
  };
  const first = sessionManager.appendMessage({ role: 'user', content: 'start', timestamp: Date.now() });
  await run('update_plan', 'p1', { plan: [{ step: 'Choose output', status: 'in_progress' }] });
  assert.match(widgets.get('update_plan').join(' '), /Choose output/);
  const q = await run('question', 'q1', {
    questions: [
      { header: 'Output', question: 'Which kind?', options: [{ label: 'csv' }] },
      { header: 'Formatting', question: 'Spaces?', options: [{ label: 'yes' }] },
    ],
  });
  assert.deepEqual(
    q.details.answers.map((a) => a.answer),
    ['typed choice', 'yes'],
  );
  assert.equal(replies.length, 0);
  sessionManager.appendCompaction('Previous work', null, 100);
  const projection = sessionManager.buildSessionProjection().messages;
  assert.equal(
    projection.some((m) => m.role === 'toolResult'),
    false,
  );
  const restore = () => runner.emitContext(sessionManager.buildSessionProjection().messages);
  const reminders = (messages) => messages.filter((m) => m.customType === 'plan-snapshot');
  assert.equal(reminders(await restore()).length, 1);
  assert.equal(reminders(sessionManager.buildSessionProjection().messages).length, 0);
  await session.prompt('/todo off');
  assert.deepEqual(session.getActiveToolNames(), ['question']);
  assert.equal(reminders(await restore()).length, 0);
  await session.prompt('/todo on');
  await session.prompt('/todo');
  assert.match(notices.at(-1), /Choose output/);
  const saved = sessionManager.getLeafId();
  sessionManager.branch(first);
  await runner.emit({ type: 'session_tree', newLeafId: first, oldLeafId: saved });
  assert.equal(widgets.get('update_plan'), undefined);
  sessionManager.branch(saved);
  await runner.emit({ type: 'session_tree', newLeafId: saved, oldLeafId: first });
  assert.match(widgets.get('update_plan').join(' '), /Choose output/);
  assert.deepEqual(failures, []);
});
