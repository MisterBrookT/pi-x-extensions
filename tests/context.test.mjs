import assert from 'node:assert/strict';
import test from 'node:test';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import register from '../context/index.ts';

function command(sessionManager, usage) {
  let run, output;
  const tool = { name: 'lookup', description: 'private schema', parameters: { type: 'object' } };
  register({
    on() {},
    registerCommand(name, def) { assert.equal(name, 'context'); run = def.handler; },
    getActiveTools: () => ['lookup'],
    getAllTools: () => [tool, { name: 'inactive', description: 'unused'.repeat(200) }],
  });
  return async () => {
    await run('', {
      sessionManager, getContextUsage: () => usage, getSystemPrompt: () => 'private instructions',
      ui: { notify(value, kind) { assert.equal(kind, 'info'); output = value; } },
    });
    return output;
  };
}

test('the report uses the projected session, not discarded history, and only counts active schemas', async () => {
  const manager = SessionManager.inMemory();
  manager.appendMessage({ role: 'user', content: 'private old turn'.repeat(400), timestamp: 1 });
  const keep = manager.appendMessage({ role: 'user', content: 'abcd', timestamp: 2 });
  manager.appendCompaction('summary', keep, 2000);
  for (const id of ['a','b']) manager.appendMessage({
    role: 'toolResult', toolCallId: id, toolName: 'lookup', isError: false, timestamp: 3,
    content: [{ type: 'text', text: 'private response' }],
  });
  const report = await command(manager, {tokens: 500, contextWindow: 2000, percent: 25})();
  assert.match(report, /500 \/ 2000/);
  assert.match(report, /User: 1\b/);
  assert.match(report, /Compaction: 2\b/);
  assert.match(report, /Tool lookup: 8\b/);
  assert.match(report, /Active tool schemas \(1\):/);
  assert.doesNotMatch(report, /private|summary|abcd|unused|inactive/);
});

test('unknown usage is not zero, tool names cannot inject lines, and message content stays private', async () => {
  const session = { buildSessionProjection: () => ({ messages: [
    {role:'toolResult',toolName:'read\nforged',content:[{type:'text',text:'sensitive'}]},
    {role:'bashExecution',command:'sensitive',output:'private',excludeFromContext:true},
  ] }) };
  const report = await command(session, { tokens: null, contextWindow: 123, percent: null })();
  assert.match(report, /unknown \/ 123/);
  assert.doesNotMatch(report, /\nforged|sensitive|private|Bash/);
});
