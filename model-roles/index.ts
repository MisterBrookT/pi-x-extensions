import { getAgentDir, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { editRole, eligibleModels } from './editor.ts';
import { effort, roleName, RoleStore, key, type Effort, type Entry, type Ref } from './store.ts';

export type ModelRolesOptions = {
  /** Folder holding models.yaml. Default: Pi's agent directory. */
  agentDir?: string | (() => string);
  /** Extra per-model check. Return false (or throw) to skip a model. No default. */
  isAvailable?: (ref: Ref, ctx: ExtensionContext) => boolean | undefined | Promise<boolean | undefined>;
  /** Most in-scope entries tried for one selection. Default 8. */
  limit?: number;
  /** What an explicitly empty scope (enabledModels: [] or --models '') means. Native Pi: 'all' (default). A host may choose 'none'.
   *  An absent setting and flag always mean every available model. */
  emptyScope?: 'all' | 'none';
  /** Used to read --models. Default process.argv. */
  argv?: readonly string[];
};

export function hasScope(enabledModels: unknown, argv: readonly string[] = process.argv): boolean {
  const flags = flagValue(argv, 'models');
  if (flags !== undefined) return flags.split(',').some(pattern => pattern.trim() !== '');
  return enabledModels !== undefined && (!Array.isArray(enabledModels) || enabledModels.length > 0);
}

const ENTRY = 'model-role-follow';
const FLAG = 'follow-model-role';
const DEFAULT_LIMIT = 8;
const isEffort = (value: unknown): value is Effort => typeof value === 'string' && (effort as readonly string[]).includes(value);
type Follow = { role: string; applied?: { key: string; level: Effort }; modelPin: boolean; effortPin?: Effort };
type Result = 'ok' | 'paused' | 'none' | 'skipped';

function parseFollow(data: unknown): Follow | undefined {
  const d = (data ?? {}) as { role?: unknown; applied?: { key?: unknown; level?: unknown }; modelPin?: unknown; effortPin?: unknown };
  if (typeof d.role !== 'string' || !roleName.test(d.role)) return undefined;
  const a = d.applied;
  const applied = typeof a?.key === 'string' && isEffort(a.level) ? { key: a.key, level: a.level } : undefined;
  return { role: d.role, ...(applied ? { applied } : {}), modelPin: d.modelPin === true, ...(isEffort(d.effortPin) ? { effortPin: d.effortPin } : {}) };
}

function flagValue(argv: readonly string[], name: string): string | undefined {
  for (let i = argv.length - 1; i >= 0; i--) {
    const arg = argv[i] ?? '';
    if (arg === `--${name}`) return argv[i + 1];
    if (arg.startsWith(`--${name}=`)) return arg.slice(name.length + 3);
  }
}

export function registerModelRoles(pi: ExtensionAPI, options: ModelRolesOptions = {}) {
  const limit = options.limit ?? DEFAULT_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('limit must be a positive integer');
  const argv = options.argv ?? process.argv;
  const emptyScope = options.emptyScope ?? 'all';
  const store = () => new RoleStore(typeof options.agentDir === 'function' ? options.agentDir() : options.agentDir ?? getAgentDir());
  let follow: Follow | undefined;
  let saved: string | undefined;
  let failed = false; // The last selection found nothing. Only an input or an explicit command retries.
  let lastError: string | undefined;

  // Entries are plain copies so later state changes never rewrite history.
  const snap = (f: Follow | undefined) => f ? structuredClone(f) : { role: null };
  const persist = () => {
    const snapshot = snap(follow);
    const text = JSON.stringify(snapshot);
    if (text === saved) return;
    pi.appendEntry(ENTRY, snapshot);
    saved = text;
  };
  const restore = (ctx: ExtensionContext) => {
    const last = ctx.sessionManager.getBranch().findLast(e => e.type === 'custom' && e.customType === ENTRY);
    follow = last?.type === 'custom' ? parseFollow(last.data) : undefined;
    saved = last?.type === 'custom' ? JSON.stringify(snap(follow)) : undefined;
  };
  const eligible = (ctx: ExtensionContext) => {
    const configured = pi.getSettings().enabledModels;
    const mode = configured !== undefined || flagValue(argv, 'models') !== undefined ? emptyScope : 'all';
    return new Map(eligibleModels(ctx.modelRegistry.getAvailable(), ctx.scopedModels, hasScope(configured, argv), mode).map(m => [key(m), m]));
  };

  // First selectable entry in role order, bounded by `limit`. `keep` leaves the current model alone when it already is that entry.
  async function pick(ctx: ExtensionContext, role: string, keep: boolean): Promise<Entry | undefined> {
    if (!roleName.test(role)) return;
    const table = store().read();
    const models = eligible(ctx);
    const rows = (Object.hasOwn(table, role) ? table[role] ?? [] : []).filter(m => models.has(key(m))).slice(0, limit);
    for (const row of rows) {
      const model = models.get(key(row));
      if (!model) continue;
      try {
        if (options.isAvailable && await options.isAvailable({ provider: row.provider, id: row.id }, ctx) === false) continue;
        if (!ctx.isIdle()) return;
        if (!(keep && ctx.model && key(ctx.model) === key(row)) && !await pi.setModel(model)) continue;
      } catch { continue; }
      return row;
    }
  }

  // Runs only at idle session boundaries. Manual picks are found by comparing the actual state with what this
  // module last applied, never from single events (a same-id model clone emits transient effort events).
  async function reconcile(ctx: ExtensionContext, retry: boolean): Promise<Result> {
    const state = follow;
    if (!state || !ctx.isIdle()) return 'skipped';
    try {
      const last = state.applied, level = pi.getThinkingLevel() as Effort;
      if (last && ctx.model && key(ctx.model) !== last.key) state.modelPin = true;
      else if (last && level !== last.level) state.effortPin = level;
      if (state.modelPin) { persist(); return 'paused'; }
      if (failed && !retry) return 'none';
      const row = await pick(ctx, state.role, true);
      failed = !row;
      if (!row) return 'none';
      const want = state.effortPin ?? row.thinking;
      if (want && pi.getThinkingLevel() !== want) pi.setThinkingLevel(want);
      state.applied = { key: key(row), level: pi.getThinkingLevel() as Effort };
      lastError = undefined;
      persist();
      return 'ok';
    } catch (e) {
      failed = true;
      const message = e instanceof Error ? e.message : 'Role selection failed';
      if (message !== lastError) ctx.ui.notify(message, 'error');
      lastError = message;
      return 'none';
    }
  }
  const unavailable = (role: string) => `No selectable model for role ${role || '(missing)'}`;

  pi.registerFlag(FLAG, { description: 'Follow a model role from the start (--model or --thinking pins that part)', type: 'string' });
  pi.registerCommand('model-roles', {
    description: 'Edit the ordered model and effort list for a role',
    handler: async (args, ctx) => {
      if (!ctx.hasUI) throw new Error('Model roles require an interactive session');
      try {
        const role = args.trim() || await ctx.ui.input('Role name');
        if (!role) return;
        if (!roleName.test(role)) throw new Error('Use letters, numbers, underscores or hyphens for the role name');
        await editRole(ctx.ui, store(), role, [...eligible(ctx).values()]);
      } catch (e) { ctx.ui.notify((e as Error).message, 'error'); }
    },
  });
  pi.registerCommand('use-model-role', {
    description: 'Select the first available, in-scope model for a role in this session only',
    handler: async (args, ctx) => {
      try {
        if (!ctx.isIdle()) throw new Error('Wait for the current run to finish before selecting a model');
        const role = args.trim(), row = await pick(ctx, role, false);
        if (!row) throw new Error(unavailable(role));
        if (row.thinking !== undefined) pi.setThinkingLevel(row.thinking);
      } catch (e) { ctx.ui.notify((e as Error).message, 'error'); }
    },
  });
  pi.registerCommand('follow-model-role', {
    description: 'Keep this session on the first available model of a role; "off" stops',
    handler: async (args, ctx) => {
      const role = args.trim(), before = follow, wasFailed = failed;
      try {
        if (!role) { ctx.ui.notify(follow ? `Following ${follow.role}${follow.modelPin ? ' (paused by a model pick)' : ''}` : 'Not following a model role', 'info'); return; }
        if (role === 'off') { follow = undefined; failed = false; persist(); return; }
        if (!roleName.test(role)) throw new Error('Use letters, numbers, underscores or hyphens for the role name');
        if (!ctx.isIdle()) throw new Error('Wait for the current run to finish before following a role');
        follow = { role, modelPin: false };
        if (await reconcile(ctx, true) !== 'ok') throw new Error(unavailable(role));
      } catch (e) {
        follow = before; failed = wasFailed;
        ctx.ui.notify((e as Error).message, 'error');
      }
    },
  });

  pi.on('session_start', async (event, ctx) => {
    restore(ctx);
    failed = false;
    const requested = event.reason === 'startup' ? pi.getFlag(FLAG) : undefined;
    if (typeof requested === 'string') {
      if (!roleName.test(requested)) {
        ctx.ui.notify('Invalid follow-model-role name. Choose a valid role or turn following off.', 'error');
        follow = { role: '', modelPin: false };
        failed = true;
        return;
      }
      if (requested === 'off') { follow = undefined; persist(); return; }
      if (follow?.role !== requested) follow = { role: requested, modelPin: false };
    }
    if (follow && event.reason === 'startup') {
      const level = flagValue(argv, 'thinking');
      if (flagValue(argv, 'model') || flagValue(argv, 'provider')) follow.modelPin = true;
      if (isEffort(level)) follow.effortPin = level;
    }
    await reconcile(ctx, true);
  });
  pi.on('session_tree', async (_event, ctx) => { restore(ctx); await reconcile(ctx, false); });
  pi.on('agent_settled', async (event, ctx) => { if (!event.aborted) await reconcile(ctx, false); });
  pi.on('input', async (_event, ctx) => {
    const result = await reconcile(ctx, true);
    if (result !== 'none' || !follow) return { action: 'continue' as const };
    ctx.ui.notify(`${unavailable(follow.role)}. Prompt not sent; fix the role or use /follow-model-role off.`, 'warning');
    return { action: 'handled' as const };
  });
  pi.on('session_shutdown', () => { follow = undefined; saved = undefined; failed = false; lastError = undefined; });
}

export default function modelRoles(pi: ExtensionAPI) { registerModelRoles(pi); }
