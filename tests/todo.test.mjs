import assert from 'node:assert/strict';
import test from 'node:test';
import todo from '../todo/index.ts';

const steps = [
  { step: '  source ', status: 'completed' },
  { step: 'build', status: 'in_progress', after: [1] },
  { step: 'inspect', status: 'pending', after: [2, 2], job: '1' },
];
function setup(branch = []) {
  const handlers = new Map(),
    notes = [];
  let tool,
    command,
    widget,
    active = ['read', 'update_plan'];
  todo({
    registerTool(t) {
      tool = t;
    },
    registerCommand(name, c) {
      assert.equal(name, 'todo');
      command = c;
    },
    getActiveTools: () => [...active],
    setActiveTools: (next) => {
      active = next;
    },
    on: (name, fn) => handlers.set(name, fn),
  });
  const ctx = {
    hasUI: true,
    ui: {
      setWidget: (_, w) => {
        widget = w;
      },
      notify: (s) => notes.push(s),
    },
    sessionManager: { getBranch: () => branch },
  };
  const emit = (name, data = {}) => handlers.get(name)?.({ type: name, ...data }, ctx);
  emit('session_start');
  const apply = async (plan = structuredClone(steps), explanation, signal) => {
    const id = String(branch.length + 1);
    const result = await tool.execute(id, { plan, explanation }, signal, undefined, ctx);
    branch.push({
      type: 'message',
      message: { role: 'toolResult', toolCallId: id, toolName: tool.name, isError: false, ...result },
    });
    return result;
  };
  return {
    emit,
    apply,
    branch,
    tool,
    active: () => active,
    changeTools: (names) => {
      active = names;
    },
    command: (arg) => command.handler(arg, ctx),
    widget: () => widget,
    notify: () => notes.at(-1),
    context: (messages) => emit('context', { messages })?.messages ?? messages,
  };
}

test('one snapshot updates explanation, dependency progress, job labels and widget', async () => {
  const h = setup();
  assert.equal(h.tool.name, 'update_plan');
  assert.equal(h.tool.executionMode, 'sequential');
  const input = structuredClone(steps);
  const r = await h.apply(input, '  staged  ');
  assert.equal(r.details.explanation, 'staged');
  assert.deepEqual(r.details.plan[2].after, [2]);
  assert.equal(r.details.plan[0].step, 'source');
  assert.match(
    r.content[0].text,
    /^staged\n\[✓\] source\n\[→\] build\n\[ \] inspect \(waits on job 1\) \(after 2\)/u,
  );
  input[1].step = 'unrelated';
  assert.match(h.widget().join(' '), /1\/3.*build/);
  assert.match((await h.apply([{ step: 'last', status: 'pending' }])).content[0].text, /dropped/i);
  await h.apply([{ step: 'last', status: 'completed' }]);
  assert.equal(h.widget(), undefined);
});

test('bad input and cancellation leave the last good snapshot intact', async () => {
  const h = setup();
  await h.apply();
  const good = h.widget();
  for (const plan of [
    [{ step: '   ', status: 'pending' }],
    [{ step: 'a', status: 'bad' }],
    [{ step: 'a', status: 'pending', after: [1] }],
    [{ step: 'a', status: 'pending', after: [2] }],
    [
      { step: 'a', status: 'pending', after: [2] },
      { step: 'b', status: 'pending', after: [1] },
    ],
    [{ step: 'a', status: 'pending', job: '  ' }],
    [{ step: 'a\x1b[2J', status: 'pending' }],
  ]) {
    await assert.rejects(h.apply(plan));
  }
  await assert.rejects(h.apply([], undefined, AbortSignal.abort()));
  assert.deepEqual(h.widget(), good);
  assert.equal(h.branch.length, 1);
});

test('restore and tree navigation use only valid snapshots on that branch, including clear', async () => {
  const h = setup();
  await h.apply();
  const first = h.branch[0];
  const errors = [
    { isError: true, details: { plan: [] } },
    { details: { plan: [null] } },
    { toolName: 'todo', details: { plan: [] } },
  ];
  for (const bad of errors) h.branch.push({ type: 'message', message: { ...first.message, ...bad } });
  const again = setup(h.branch);
  assert.deepEqual(again.widget(), h.widget());
  await again.apply([]);
  assert.equal(setup(h.branch).widget(), undefined);
  h.branch.splice(1);
  again.emit('session_tree');
  assert.deepEqual(again.widget(), h.widget());
  h.branch.length = 0;
  again.emit('session_tree');
  assert.equal(again.widget(), undefined);
});

test('Pi owns the active tools even when another command changes them', async () => {
  const h = setup();
  h.changeTools(['read']);
  await assert.rejects(h.apply(), /off/);
  await h.command('');
  assert.match(h.notify(), /off/);
  h.changeTools(['read', 'update_plan']);
  await h.apply();
  assert.ok(h.widget());
});

test('show and toggle only this tool; disabled plans stay hidden until reenabled', async () => {
  const h = setup();
  await h.apply();
  await h.command('off');
  await h.command('off');
  assert.deepEqual(h.active(), ['read']);
  assert.equal(h.widget(), undefined);
  await assert.rejects(h.apply([]));
  await h.command('on');
  await h.command('on');
  assert.deepEqual(h.active(), ['read', 'update_plan']);
  await h.command('');
  assert.match(h.notify(), /inspect/);
  await h.command('invalid');
  assert.match(h.notify(), /usage/i);
  h.emit('session_shutdown');
  assert.equal(h.widget(), undefined);
});

test('compacted plan returns once in model context only if its snapshot is missing', async () => {
  const h = setup();
  await h.apply();
  const summary = { role: 'compactionSummary', summary: 'retained', timestamp: 99 };
  const next = { role: 'user', content: 'next' };
  const kept = [summary, h.branch[0].message, next];
  assert.deepEqual(h.context(kept), kept);
  const original = [summary, next];
  const out = h.context(original);
  assert.equal(original.length, 2);
  assert.equal(out.length, 3);
  assert.equal(out[1].role, 'custom');
  assert.match(out[1].content, /inspect/);
  assert.deepEqual(h.context(out), out);
  assert.deepEqual(h.context([next]), [next]);
  await h.apply([]);
  assert.match(h.context(original)[1].content, /cleared/i);
  await h.command('off');
  assert.deepEqual(h.context(original), original);
});

test('only a matching job follow-up gets a reminder, never another turn or a stale job after reload', async () => {
  const h = setup();
  await h.apply();
  const done = {
    role: 'custom',
    customType: 'job-result',
    details: { id: '1', state: 'completed' },
    content: 'output',
  };
  const out = h.context([done]);
  assert.match(out.at(-1).content, /step 3/i);
  assert.equal(done.content, 'output');
  for (const details of [
    { id: '1', slot: true },
    { id: '1', memory: true },
    { id: '2', state: 'failed' },
  ])
    assert.equal(h.context([{ ...done, details }])[0].content, 'output');
  assert.equal(h.context([done, { role: 'user', content: 'next' }]).length, 2);
  assert.deepEqual(setup(h.branch).context([done]), [done]);
  h.emit('session_tree');
  assert.deepEqual(h.context([done]), [done]);
});
