import assert from 'node:assert/strict';
import test from 'node:test';
import register from '../question/index.ts';

const OTHER = 'Type your own answer';

function tool() {
  const tools = [];
  register({ registerTool: (t) => tools.push(t) });
  assert.equal(tools.length, 1);
  return tools[0];
}

/** A scripted Pi UI: each select/input call takes the next step; a step gets (title, options) and returns the reply. */
function scripted(steps) {
  const calls = [];
  const next = (kind, title, options, opts) => {
    calls.push({ kind, title, options, opts });
    assert.ok(steps.length > 0, `unexpected ${kind}: ${title}`);
    const step = steps.shift();
    return typeof step === 'function' ? step({ title, options, opts }) : step;
  };
  const ui = {
    select: async (title, options, opts) => next('select', title, options, opts),
    input: async (title, _placeholder, opts) => next('input', title, [], opts),
  };
  return { ui, calls, left: () => steps.length };
}
const pick =
  (n) =>
  ({ options }) =>
    options[n - 1];
const run = (params, ui, { signal, mode = 'tui', hasUI = true } = {}) =>
  tool().execute('call-1', params, signal, undefined, { mode, hasUI, ui });
const text = (r) => r.content.map((c) => c.text).join('\n');

const one = {
  question: 'Which store?',
  options: [{ label: 'SQLite', description: 'single file' }, { label: 'Postgres' }],
};
const many = {
  questions: [
    {
      header: 'Store',
      question: 'Which store?',
      context: 'Data is small.',
      options: [{ label: 'SQLite' }, { label: 'Postgres' }],
    },
    {
      header: 'Cache',
      question: 'Cache it?',
      options: [{ label: 'Yes' }, { label: 'No', description: 'simpler' }],
    },
    { header: 'Name', question: 'Name?', options: [{ label: 'a' }, { label: 'b' }] },
  ],
};

test('tool is sequential, takes 1-3 questions and carries a prompt guideline', () => {
  const t = tool();
  assert.equal(t.name, 'question');
  assert.equal(t.executionMode, 'sequential');
  assert.equal(t.parameters.properties.questions.maxItems, 3);
  assert.equal(t.parameters.properties.questions.minItems, 1);
  assert.ok(t.promptGuidelines?.length);
});

test('one question: a pick is the answer at once, with context and descriptions shown', async () => {
  const s = scripted([pick(2)]);
  const r = await run({ ...one, context: 'Only one writer.' }, s.ui);
  assert.equal(s.calls.length, 1);
  assert.match(s.calls[0].title, /Only one writer\./);
  assert.match(s.calls[0].title, /Which store\?/);
  assert.match(s.calls[0].options[0], /SQLite.*single file/);
  assert.equal(s.calls[0].options.at(-1), OTHER);
  assert.match(text(r), /Postgres/);
  assert.deepEqual(r.details, {
    status: 'answered',
    answers: [{ question: 'Which store?', answer: 'Postgres', source: 'option', index: 2 }],
  });
});

test('freeform: the typed text is trimmed; Esc or empty text returns to the options', async () => {
  const s = scripted([pick(3), undefined, pick(3), '   ', pick(3), '  my own  ']);
  const r = await run(one, s.ui);
  assert.equal(s.left(), 0);
  assert.deepEqual(
    s.calls.map((c) => c.kind),
    ['select', 'input', 'select', 'input', 'select', 'input'],
  );
  assert.match(text(r), /my own/);
  assert.deepEqual(r.details.answers[0], { question: 'Which store?', answer: 'my own', source: 'freeform' });
});

test('several questions: nothing is submitted until the review, then submit returns every answer', async () => {
  const s = scripted([
    pick(1),
    pick(2),
    pick(1),
    ({ title, options }) => {
      for (const w of ['Store', 'SQLite', 'Cache', 'No', 'Name', 'a']) assert.match(title, new RegExp(w));
      assert.equal(options.at(-1), 'Cancel');
      return options[0];
    },
  ]);
  const r = await run(many, s.ui);
  assert.equal(s.left(), 0);
  assert.match(s.calls[0].title, /Data is small\./);
  assert.match(s.calls[0].title, /1\/3/);
  assert.deepEqual(
    r.details.answers.map((a) => [a.header, a.answer, a.source]),
    [
      ['Store', 'SQLite', 'option'],
      ['Cache', 'No', 'option'],
      ['Name', 'a', 'option'],
    ],
  );
  assert.match(text(r), /Cache: No/);
});

test('review lets any answer be edited, including freeform, before submitting', async () => {
  const s = scripted([
    pick(1),
    pick(1),
    pick(1),
    ({ options }) => options.find((o) => /^Edit.*Cache/.test(o)),
    ({ title }) => {
      assert.match(title, /Current answer: Yes/);
      return undefined;
    }, // Esc keeps the old answer
    ({ options }) => options.find((o) => /^Edit.*Cache/.test(o)),
    pick(3),
    'maybe',
    ({ title, options }) => {
      assert.match(title, /maybe/);
      return options[0];
    },
  ]);
  const r = await run(many, s.ui);
  assert.equal(s.left(), 0);
  assert.deepEqual(r.details.answers[1], {
    header: 'Cache',
    question: 'Cache it?',
    answer: 'maybe',
    source: 'freeform',
  });
});

test('cancel mid-way or at review returns no answers at all', async () => {
  const early = await run(many, scripted([pick(1), undefined]).ui);
  assert.equal(early.details.status, 'cancelled');
  assert.equal(early.details.answers, undefined);
  assert.match(text(early), /cancel/i);
  const late = await run(many, scripted([pick(1), pick(1), pick(1), ({ options }) => options.at(-1)]).ui);
  assert.equal(late.details.status, 'cancelled');
  assert.doesNotMatch(text(late), /SQLite/);
  const esc = await run(many, scripted([pick(1), pick(1), pick(1), undefined]).ui);
  assert.equal(esc.details.status, 'cancelled');
  assert.equal((await run(one, scripted([undefined]).ui)).details.status, 'cancelled');
});

test('a label equal to a built-in row cannot be confused with it, and freeform text is one safe line', async () => {
  const labels = [OTHER, 'Cancel', 'Submit answers'];
  const params = { question: 'q', options: labels.map((label) => ({ label })) };
  const s = scripted([pick(1)]);
  const r = await run(params, s.ui);
  assert.equal(new Set(s.calls[0].options).size, s.calls[0].options.length);
  assert.equal(r.details.answers[0].source, 'option');
  const typed = scripted([pick(4), '  a\u001b[31m\nb\u202e  c\t\u0000 ']);
  const t = await run(params, typed.ui);
  assert.deepEqual(t.details.answers[0], { question: 'q', answer: 'a [31m b c', source: 'freeform' });
});

test('an unknown reply from the UI is a cancel, never an answer', async () => {
  const r = await run(one, scripted(['something else']).ui);
  assert.equal(r.details.status, 'cancelled');
});

test('abort: a signal already aborted asks nothing; one fired while waiting cancels even if the UI ignores it', async () => {
  const done = new AbortController();
  done.abort();
  const s = scripted([]);
  const r = await run(one, s.ui, { signal: done.signal });
  assert.equal(s.calls.length, 0);
  assert.deepEqual(r.details, { status: 'cancelled', reason: 'aborted' });

  const live = new AbortController();
  const hang = scripted([() => new Promise(() => {})]);
  const pending = run(many, hang.ui, { signal: live.signal });
  assert.equal(hang.calls.length, 1);
  live.abort();
  assert.deepEqual((await pending).details, { status: 'cancelled', reason: 'aborted' });
  assert.equal(hang.calls[0].opts.signal, live.signal);

  const typing = new AbortController();
  const opened = Promise.withResolvers();
  const input = scripted([
    pick(3),
    () => {
      opened.resolve();
      return new Promise(() => {});
    },
  ]);
  const waiting = run(one, input.ui, { signal: typing.signal });
  await opened.promise;
  assert.equal(input.calls[1].kind, 'input');
  assert.equal(input.calls[1].opts.signal, typing.signal);
  typing.abort();
  assert.equal((await waiting).details.reason, 'aborted');
});

test('no interactive UI: refuse without asking and without guessing', async () => {
  for (const ctx of [{ mode: 'rpc' }, { mode: 'print' }, { mode: 'json' }, { mode: 'tui', hasUI: false }]) {
    const s = scripted([]);
    await assert.rejects(run(one, s.ui, ctx), /interactive/i);
    assert.equal(s.calls.length, 0);
  }
});

test('invalid calls are refused before any UI shows', async () => {
  const bad = [
    {},
    { question: 'q' },
    { options: [{ label: 'a' }] },
    { question: ' ', options: [{ label: 'a' }] },
    { ...one, questions: many.questions },
    { questions: [] },
    { questions: [...many.questions, many.questions[0]] },
    { question: 'q', options: [] },
    { question: 'q', options: [{ label: 'a' }, { label: 'a' }] },
    { question: 'q', options: [{ label: ' ' }] },
    { question: 'q', options: [{ label: 'a\u001b[31m' }] },
    { question: 'q', options: [{ label: 'a', description: 'b\u202ec' }] },
    { question: 'q\u0007', options: [{ label: 'a' }] },
    { question: 'q', context: 'x\u001b]0;t\u0007', options: [{ label: 'a' }] },
    { question: 'x'.repeat(501), options: [{ label: 'a' }] },
    { question: 'q', options: Array.from({ length: 9 }, (_, i) => ({ label: `o${i}` })) },
    { questions: [{ question: 'q', options: [{ label: 'a' }] }] },
    { questions: [{ header: '', question: 'q', options: [{ label: 'a' }] }] },
    {
      questions: [
        { header: 'h', question: 'q', options: [{ label: 'a' }] },
        { header: 'h', question: 'r', options: [{ label: 'a' }] },
      ],
    },
  ];
  for (const params of bad) {
    const s = scripted([]);
    await assert.rejects(run(params, s.ui), Error, JSON.stringify(params));
    assert.equal(s.calls.length, 0);
  }
});

test('one entry in questions behaves as one question, without review', async () => {
  const s = scripted([pick(2)]);
  const r = await run({ questions: [many.questions[0]] }, s.ui);
  assert.equal(s.calls.length, 1);
  assert.equal(r.details.answers[0].answer, 'Postgres');
  assert.equal(r.details.answers[0].header, 'Store');
});

test('does not truncate a freeform answer or submit an answer after Stop', async () => {
  const long = `${'a'.repeat(1000)} ONLY for tests`;
  const typed = await run(one, scripted([pick(3), long]).ui);
  assert.equal(typed.details.answers[0].answer, long);
  const stop = new AbortController();
  const pending = run(one, scripted([pick(1)]).ui, { signal: stop.signal });
  stop.abort();
  assert.equal((await pending).details.status, 'cancelled');
});

test('results are plain text for Pi default rendering', async () => {
  const r = await run(one, scripted([pick(1)]).ui);
  assert.equal(
    r.content.every((c) => c.type === 'text'),
    true,
  );
});
