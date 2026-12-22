// See Pi's question and questionnaire examples and the MIT notice in THIRD_PARTY_NOTICES.md.
import type { ExtensionAPI, ExtensionToolContext } from '@earendil-works/pi-coding-agent';
import { type Static, Type } from 'typebox';

const OTHER = 'Type your own answer';
const SUBMIT = 'Submit answers';
const CANCEL = 'Cancel';
const MAX_OPTIONS = 8;
const MAX_QUESTIONS = 3;
const LIMITS = { header: 40, label: 120, description: 300, question: 500, context: 1500 } as const;
/** Control, format (bidi, zero-width) and line-separator characters. Escape sequences start with one of these. */
const UNSAFE = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

const OptionSchema = Type.Object({
  label: Type.String({ description: 'The value returned when this row is selected. Use distinct labels.' }),
  description: Type.Optional(
    Type.String({ description: 'Optional hint for this row. The hint is not part of the answer.' }),
  ),
});
const ContextSchema = Type.String({
  description: 'Optional background for this dialog, such as an output format constraint.',
});
const OptionsSchema = Type.Array(OptionSchema, {
  minItems: 1,
  maxItems: MAX_OPTIONS,
  description: 'Supply one to eight rows. The dialog adds a text input choice.',
});
const AskedSchema = Type.Object({
  header: Type.String({ description: 'Unique name used to identify the answer during review.' }),
  question: Type.String({ description: 'Prompt for this dialog.' }),
  context: Type.Optional(ContextSchema),
  options: OptionsSchema,
});
const Parameters = Type.Object({
  question: Type.Optional(
    Type.String({ description: 'For a single response, set this prompt and provide options.' }),
  ),
  context: Type.Optional(ContextSchema),
  options: Type.Optional(OptionsSchema),
  questions: Type.Optional(
    Type.Array(AskedSchema, {
      minItems: 1,
      maxItems: MAX_QUESTIONS,
      description:
        'A batch of up to three dialogs. Put all fields inside each item. Batches of two or more end with a review.',
    }),
  ),
});
type QuestionParams = Static<typeof Parameters>;

interface Choice {
  label: string;
  description?: string;
}
interface Asked {
  header?: string;
  question: string;
  context?: string;
  options: Choice[];
}
export interface Answer {
  header?: string;
  question: string;
  answer: string;
  source: 'option' | 'freeform';
  /** 1-based position of the chosen option. */
  index?: number;
}
export type QuestionDetails =
  | { status: 'answered'; answers: Answer[] }
  | { status: 'cancelled'; reason?: 'user' | 'aborted' };

type ToolResult = { content: { type: 'text'; text: string }[]; details: QuestionDetails };

/** Check the call and turn both forms into one list. Throws a plain Error naming the first problem. */
function normalize(params: QuestionParams): Asked[] {
  /** A required text. Only multi-line texts may contain a newline; no text may carry other control characters. */
  const clean = (text: string | undefined, what: string, max: number, multiline = false): string => {
    const value = text?.trim();
    if (!value) throw new Error(`${what} must not be empty`);
    if (value.length > max) throw new Error(`${what} is longer than ${max} characters`);
    if (UNSAFE.test(multiline ? value.replace(/\n/g, '') : value))
      throw new Error(`${what} contains control characters`);
    return value;
  };
  const options = (raw: readonly Choice[] | undefined, what: string): Choice[] => {
    if (!raw?.length) throw new Error(`${what} needs at least one option`);
    if (raw.length > MAX_OPTIONS) throw new Error(`${what} has more than ${MAX_OPTIONS} options`);
    const seen = new Set<string>();
    return raw.map((option) => {
      const label = clean(option.label, `${what}: option label`, LIMITS.label);
      const key = label.toLowerCase();
      if (seen.has(key)) throw new Error(`${what}: duplicate option "${label}"`);
      seen.add(key);
      const description = option.description?.trim();
      return description
        ? { label, description: clean(description, `${what}: option description`, LIMITS.description) }
        : { label };
    });
  };
  const context = (text: string | undefined, what: string): { context?: string } => {
    const value = text?.trim();
    return value ? { context: clean(value, `${what}: context`, LIMITS.context, true) } : {};
  };

  if (params.questions) {
    if (params.question !== undefined || params.options !== undefined || params.context !== undefined) {
      throw new Error('use either question and options, or questions, not both');
    }
    if (params.questions.length < 1 || params.questions.length > MAX_QUESTIONS) {
      throw new Error(`questions takes 1 to ${MAX_QUESTIONS} entries`);
    }
    const headers = new Set<string>();
    return params.questions.map((q, i) => {
      const what = `question ${i + 1}`;
      const header = clean(q.header, `${what}: header`, LIMITS.header);
      if (headers.has(header.toLowerCase())) throw new Error(`${what}: duplicate header "${header}"`);
      headers.add(header.toLowerCase());
      return {
        header,
        question: clean(q.question, `${what}: question`, LIMITS.question, true),
        ...context(q.context, what),
        options: options(q.options, what),
      };
    });
  }
  return [
    {
      question: clean(params.question, 'question', LIMITS.question, true),
      ...context(params.context, 'question'),
      options: options(params.options, 'question'),
    },
  ];
}

/** What the user typed, as one safe line: control characters and runs of whitespace become one space. */
const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\u2028\u2029\s]+/gu, ' ').trim();

const describe = (choice: Choice, index: number): string =>
  `${index + 1}. ${choice.label}${choice.description ? ` — ${choice.description}` : ''}`;

class Aborted extends Error {}

/** Ask for the answers; resolves to the answers, or undefined when the user cancels. Throws Aborted on abort. */
async function collect(
  asked: Asked[],
  ctx: ExtensionToolContext,
  signal: AbortSignal | undefined,
): Promise<Answer[] | undefined> {
  const opts = signal ? { signal } : undefined;
  async function wait<T>(open: () => Promise<T>): Promise<T> {
    if (signal?.aborted) throw new Aborted();
    if (!signal) return open();
    return new Promise<T>((resolve, reject) => {
      const stop = () => reject(new Aborted());
      signal.addEventListener('abort', stop, { once: true });
      const cleanup = () => signal.removeEventListener('abort', stop);
      try {
        open().then(
          (value) => {
            cleanup();
            resolve(value);
          },
          (error) => {
            cleanup();
            reject(error);
          },
        );
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }
  const many = asked.length > 1;

  /** Ask one question. Undefined means the user backed out (Esc). */
  const ask = async (q: Asked, position: number, current?: Answer): Promise<Answer | undefined> => {
    const head = [
      many ? `[${position + 1}/${asked.length}] ${q.header}` : undefined,
      q.context,
      q.question,
      current ? `Current answer: ${current.answer}` : undefined,
    ]
      .filter(Boolean)
      .join('\n');
    const shown = [...q.options.map(describe), OTHER];
    for (;;) {
      const reply = await wait(() => ctx.ui.select(head, shown, opts));
      const at = reply === undefined ? -1 : shown.indexOf(reply);
      if (at < 0) return undefined;
      if (at < q.options.length) {
        return {
          ...(q.header ? { header: q.header } : {}),
          question: q.question,
          answer: q.options[at].label,
          source: 'option',
          index: at + 1,
        };
      }
      const typed = oneLine((await wait(() => ctx.ui.input(q.question, 'Your answer', opts))) ?? '');
      if (typed)
        return {
          ...(q.header ? { header: q.header } : {}),
          question: q.question,
          answer: typed,
          source: 'freeform',
        };
    }
  };

  const answers: Answer[] = [];
  for (const [i, q] of asked.entries()) {
    const answer = await ask(q, i);
    if (!answer) return undefined;
    answers.push(answer);
  }
  if (!many) return answers;

  for (;;) {
    const edits = answers.map((a, i) => `Edit ${i + 1}. ${a.header}`);
    const title = ['Review your answers', ...answers.map((a) => `${a.header}: ${a.answer}`)].join('\n');
    const reply = await wait(() => ctx.ui.select(title, [SUBMIT, ...edits, CANCEL], opts));
    if (reply === SUBMIT) return answers;
    const edit = reply === undefined ? -1 : edits.indexOf(reply);
    if (edit < 0) return undefined;
    const changed = await ask(asked[edit], edit, answers[edit]);
    if (changed) answers[edit] = changed;
  }
}

function summary(answers: Answer[]): string {
  if (answers.length === 1 && !answers[0].header) {
    const [a] = answers;
    return a.source === 'freeform' ? `User wrote: ${a.answer}` : `User selected: ${a.index}. ${a.answer}`;
  }
  return [
    'User answered:',
    ...answers.map((a) => `${a.header}: ${a.answer}${a.source === 'freeform' ? ' (wrote)' : ''}`),
  ].join('\n');
}

const cancelled = (reason: 'user' | 'aborted'): ToolResult => ({
  content: [
    {
      type: 'text',
      text:
        reason === 'aborted'
          ? 'The question was aborted; the user gave no answer'
          : 'The user cancelled; no answers were given',
    },
  ],
  details: { status: 'cancelled', reason },
});

export default function question(pi: ExtensionAPI): void {
  pi.registerTool({
    name: 'question',
    label: 'Question',
    description:
      'Collect a decision in the terminal. A single reply returns immediately. For a batch, return all confirmed replies or a cancellation with no answers.',
    promptSnippet: 'Open a choice dialog with a freeform input row',
    promptGuidelines: ['Treat a cancelled dialog as unanswered. Never infer a default from it.'],
    parameters: Parameters,
    executionMode: 'sequential',

    async execute(_toolCallId, params, signal, _onUpdate, ctx): Promise<ToolResult> {
      if (ctx.mode !== 'tui' || !ctx.hasUI) throw new Error('This dialog requires an interactive terminal.');
      const asked = normalize(params);
      if (signal?.aborted) return cancelled('aborted');
      try {
        const answers = await collect(asked, ctx, signal);
        if (signal?.aborted) return cancelled('aborted');
        if (!answers) return cancelled('user');
        return {
          content: [{ type: 'text', text: summary(answers) }],
          details: { status: 'answered', answers },
        };
      } catch (error) {
        if (signal?.aborted || error instanceof Aborted) return cancelled('aborted');
        throw error;
      }
    },
  });
}
