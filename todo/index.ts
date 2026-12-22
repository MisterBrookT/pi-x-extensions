import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { formatPlan } from './format.ts';

const TOOL = 'update_plan';
const WIDGET = TOOL;
const SNAPSHOT_TYPE = 'plan-snapshot';
const JOB_REMINDER_TYPE = 'plan-job-reminder';

const StepSchema = Type.Object({
  step: Type.String({ description: 'One-line step description' }),
  status: Type.Union([Type.Literal('pending'), Type.Literal('in_progress'), Type.Literal('completed')]),
  after: Type.Optional(
    Type.Array(Type.Integer(), { description: 'List prerequisite positions, counting from 1.' }),
  ),
  job: Type.Optional(Type.String({ description: 'Optional ID from a job started in this session.' })),
});

const ParamsSchema = Type.Object({
  plan: Type.Array(StepSchema, { description: 'Ordered replacement for the current plan; use [] to clear.' }),
  explanation: Type.Optional(Type.String({ description: 'Optional note describing this revision.' })),
});

type PlanStep = Static<typeof StepSchema>;
type Snapshot = { plan: PlanStep[]; explanation?: string };
type State = Snapshot & { callId?: string };
class BadSnapshot extends Error {}

const UNSAFE = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;

function cleanText(value: string, label: string): string {
  if (UNSAFE.test(value)) throw new BadSnapshot(`${label} contains control characters`);
  const trimmed = value.trim();
  if (!trimmed) throw new BadSnapshot(`${label} must not be blank`);
  return trimmed;
}

/** Validates and normalizes a plan snapshot. Throws on any problem. */
function normalize(input: unknown): Snapshot {
  if (!Value.Check(ParamsSchema, input))
    throw new BadSnapshot('Invalid plan: expected { plan: [{ step, status, after?, job? }], explanation? }');
  const count = input.plan.length;
  const plan: PlanStep[] = input.plan.map((raw, index) => {
    const n = index + 1;
    const step: PlanStep = { step: cleanText(raw.step, `Step ${n}`), status: raw.status };
    if (raw.after !== undefined) {
      const after: number[] = [];
      for (const dep of raw.after) {
        if (dep < 1 || dep > count)
          throw new BadSnapshot(`Step ${n}: prerequisite ${dep} is out of range 1-${count}`);
        if (dep === n) throw new BadSnapshot(`Step ${n} cannot depend on itself`);
        if (!after.includes(dep)) after.push(dep);
      }
      if (after.length) step.after = after;
    }
    if (raw.job !== undefined) step.job = cleanText(raw.job, `Step ${n} job`);
    return step;
  });

  // Circular dependency check (depth-first, 0 = new, 1 = visiting, 2 = done).
  const mark = new Array<number>(count).fill(0);
  const visit = (i: number): void => {
    if (mark[i] === 2) return;
    if (mark[i] === 1) throw new BadSnapshot(`Circular dependency involving step ${i + 1}`);
    mark[i] = 1;
    for (const dep of plan[i].after ?? []) visit(dep - 1);
    mark[i] = 2;
  };
  for (let i = 0; i < count; i++) visit(i);

  const snapshot: Snapshot = { plan };
  if (input.explanation !== undefined) {
    if (UNSAFE.test(input.explanation)) throw new BadSnapshot('Explanation contains control characters');
    const explanation = input.explanation.trim();
    if (explanation) snapshot.explanation = explanation;
  }
  return snapshot;
}

function completedCount(plan: readonly PlanStep[]): number {
  return plan.filter((s) => s.status === 'completed').length;
}

function describe(plan: PlanStep[]): string {
  return plan.length ? formatPlan(plan) : 'Plan cleared';
}

function widgetLines(plan: readonly PlanStep[]): string[] | undefined {
  if (!plan.length) return undefined;
  const done = completedCount(plan);
  if (done === plan.length) return undefined;
  const current = plan.find((s) => s.status === 'in_progress') ?? plan.find((s) => s.status === 'pending');
  return current ? [`${done}/${plan.length} ${current.step}`] : undefined;
}

export default function (pi: ExtensionAPI) {
  let state: State = { plan: [] };
  // Job ids supplied by update_plan calls in this runtime since the last restore.
  let runJobs = new Set<string>();

  const isActive = (): boolean => pi.getActiveTools().includes(TOOL);

  const refreshWidget = (ctx: ExtensionContext): void => {
    if (!ctx.hasUI) return;
    ctx.ui.setWidget(WIDGET, isActive() ? widgetLines(state.plan) : undefined);
  };

  const restore = (ctx: ExtensionContext): void => {
    state = { plan: [] };
    runJobs = new Set();
    const branch = ctx.sessionManager.getBranch();
    for (let i = branch.length - 1; i >= 0; i--) {
      const entry = branch[i];
      if (entry.type !== 'message') continue;
      const msg = entry.message;
      if (msg.role !== 'toolResult' || msg.toolName !== TOOL || msg.isError) continue;
      try {
        const snapshot = normalize(msg.details);
        state = { ...snapshot, callId: msg.toolCallId };
        break;
      } catch (error) {
        if (!(error instanceof BadSnapshot)) throw error;
        // An invalid history entry does not replace the last good snapshot.
      }
    }
    refreshWidget(ctx);
  };

  pi.on('session_start', (_event, ctx) => restore(ctx));
  pi.on('session_tree', (_event, ctx) => restore(ctx));
  pi.on('session_shutdown', (_event, ctx) => {
    if (ctx.hasUI) ctx.ui.setWidget(WIDGET, undefined);
  });

  pi.registerTool({
    name: TOOL,
    label: 'Update Plan',
    description:
      'Record a complete task checklist on this session branch. Include finished steps when revising a task.',
    parameters: ParamsSchema,
    executionMode: 'sequential',
    async execute(id, input, signal, _update, ctx) {
      if (signal?.aborted) throw new Error('update_plan was aborted');
      if (!isActive()) throw new Error('Plan tool is off; enable it with /todo on.');
      const next = normalize(input);

      const previous = state.plan;
      const unfinished = previous.some((s) => s.status !== 'completed');
      const warn = next.plan.length > 0 && unfinished && completedCount(next.plan) < completedCount(previous);

      // Commit only after everything validated.
      state = { ...structuredClone(next), callId: id };
      runJobs = new Set(next.plan.flatMap((s) => (s.job ? [s.job] : [])));
      refreshWidget(ctx);

      const lines: string[] = [];
      if (next.explanation) lines.push(next.explanation);
      lines.push(describe(next.plan));
      if (warn) {
        lines.push(
          `Warning: rewrite dropped completed progress (${completedCount(previous)} done before, ${completedCount(next.plan)} now) while the previous plan was unfinished.`,
        );
      }
      return {
        content: [{ type: 'text', text: lines.join('\n') }],
        details: structuredClone(next),
      };
    },
  });

  pi.registerCommand('todo', {
    description: 'Show the plan, or turn the plan tool on or off: /todo [on|off]',
    handler: async (args, ctx) => {
      const arg = args.trim().toLowerCase();
      if (arg === '') {
        const status = isActive() ? 'on' : 'off';
        ctx.ui.notify(
          `Plan tool is ${status}.\n${state.plan.length ? describe(state.plan) : 'No plan'}`,
          'info',
        );
        return;
      }
      if (arg !== 'on' && arg !== 'off') {
        ctx.ui.notify('Usage: /todo, /todo on or /todo off', 'error');
        return;
      }
      const active = pi.getActiveTools();
      const has = active.includes(TOOL);
      if (arg === 'on' && !has) pi.setActiveTools([...active, TOOL]);
      if (arg === 'off' && has) pi.setActiveTools(active.filter((name) => name !== TOOL));
      refreshWidget(ctx);
      ctx.ui.notify(`Plan tool is ${arg}.`, 'info');
    },
  });

  pi.on('context', (event) => {
    if (!isActive()) return;
    const out = [...event.messages];
    let changed = false;

    // Re-inject the plan after compaction if the latest summary dropped our tool result.
    let summaryIndex = -1;
    for (let i = out.length - 1; i >= 0; i--) {
      if (out[i].role === 'compactionSummary') {
        summaryIndex = i;
        break;
      }
    }
    if (summaryIndex >= 0 && state.callId) {
      const after = out.slice(summaryIndex + 1);
      const present = after.some(
        (m) =>
          (m.role === 'toolResult' && m.toolName === TOOL && !m.isError && m.toolCallId === state.callId) ||
          (m.role === 'custom' && m.customType === SNAPSHOT_TYPE && m.details === state.callId),
      );
      if (!present) {
        const summary = out[summaryIndex];
        out.splice(summaryIndex + 1, 0, {
          role: 'custom',
          customType: SNAPSHOT_TYPE,
          details: state.callId,
          content: `Current plan (restored after compaction):\n${describe(state.plan)}`,
          display: false,
          timestamp: summary.timestamp,
        });
        changed = true;
      }
    }

    // A finished job from this run: remind the model which steps wait on it.
    const last = out[out.length - 1];
    if (last && last.role === 'custom' && last.customType === 'job-result') {
      const details = last.details as { id?: unknown; state?: unknown } | undefined;
      if (
        details &&
        typeof details.id === 'string' &&
        (details.state === 'completed' || details.state === 'failed') &&
        runJobs.has(details.id)
      ) {
        const jobId = details.id;
        const steps = state.plan.flatMap((s, i) =>
          s.job === jobId && s.status !== 'completed' ? [i + 1] : [],
        );
        if (steps.length) {
          out.push({
            role: 'custom',
            customType: JOB_REMINDER_TYPE,
            content: `Job ${jobId} ${details.state}. Update the plan for ${steps.map((n) => `step ${n}`).join(', ')}.`,
            display: false,
            timestamp: last.timestamp,
          });
          changed = true;
        }
      }
    }

    if (!changed) return;
    return { messages: out };
  });
}
