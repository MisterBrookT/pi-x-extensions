import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Socket } from 'node:net';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';

export const provider = 'test-local';
export const nativeWindow = 128_000;
const models = ['large', 'nested/second', 'small'].map(id => ({
  id, name: id, reasoning: true, input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: id === 'small' ? 48_000 : nativeWindow, maxTokens: 4096,
}));

// Tests use Pi's actual loader, command dispatch, model runtime and compaction.
// Only the last hop, a stream returning synthetic usage and text, is simulated.
export function workspace(t) {
  const network = [];
  const blocked = () => { network.push('unexpected connection'); throw new Error('offline fixture'); };
  t.mock.method(Socket.prototype, 'connect', blocked);
  t.mock.method(globalThis, 'fetch', blocked);
  t.after(() => assert.deepEqual(network, []));
  const cwd = mkdtempSync(join(tmpdir(), 'pi-session-'));
  const agentDir = join(cwd, 'agent');
  mkdirSync(agentDir);
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(cwd, { recursive: true, force: true });
  });
  const write = (name, value) => writeFileSync(join(agentDir, name), typeof value === 'string' ? value : JSON.stringify(value));
  async function open({ extensions, initial = 'large', settings = {}, scope, manager = SessionManager.inMemory(cwd), tokens = [], follow, select }) {
    const calls = [], notices = [], errors = [], compactions = [];
    const runtime = await ModelRuntime.create({
      authPath: join(agentDir, 'auth.json'), modelsPath: null, modelsStorePath: join(agentDir, 'catalog'),
      refreshOnCreate: false, allowModelNetwork: false,
    });
    const fake = {
      apiKey: 'fixture', baseUrl: 'https://offline.invalid', models,
      streamSimple(model) {
        const stream = createAssistantMessageEventStream();
        const input = tokens[calls.length] ?? 10;
        calls.push({ id: model.id, window: model.contextWindow });
        const output = 1;
        const message = {
          role: 'assistant', provider: model.provider, api: model.api, model: model.id, timestamp: Date.now(),
          content: [{ type: 'text', text: 'local response' }], stopReason: 'stop',
          usage: { input, output, cacheRead: 0, cacheWrite: 0, totalTokens: input + output, cost: { ...models[0].cost, total: 0 } },
        };
        stream.push({ type: 'start', partial: message });
        stream.push({ type: 'done', reason: 'stop', message });
        stream.end();
        return stream;
      },
    };
    runtime.registerProvider(provider, { ...fake, api: 'local-stream' });
    runtime.registerProvider('alternate', { ...fake, api: 'alternate-stream' });
    await runtime.refresh({ allowNetwork: false });
    const get = id => {
      const model = runtime.getModel(provider, id);
      assert.ok(model, id);
      return model;
    };
    const settingsManager = SettingsManager.inMemory({ retry: { enabled: false }, ...settings });
    const resourceLoader = new DefaultResourceLoader({
      cwd, agentDir, settingsManager, extensionFactories: [...extensions, pi => {
        pi.on('session_before_compact', event => { compactions.push(event.reason); });
      }], noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    });
    await resourceLoader.reload();
    assert.deepEqual(resourceLoader.getExtensions().errors, []);
    if (follow) resourceLoader.getExtensions().runtime.flagValues.set('follow-model-role', follow);
    const { session } = await createAgentSession({
      cwd, agentDir, resourceLoader, settingsManager, sessionManager: manager,
      modelRuntime: runtime, noTools: true,
      ...(initial === null ? {} : { model: get(initial), thinkingLevel: 'high' }),
      scopedModels: scope?.map(id => ({ model: get(id) })),
    });
    t.after(() => session.dispose());
    await session.bindExtensions({
      uiContext: { select, notify: (text, level) => notices.push({ text, level }), setStatus() {} },
      onError: error => errors.push(error),
    });
    return { session, manager, get, calls, notices, errors, compactions, settingsManager };
  }
  return { cwd, agentDir, open, write };
}
