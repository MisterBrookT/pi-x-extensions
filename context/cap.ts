import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_COMPACTION_SETTINGS, getAgentDir,
  type CompactionSettings, type ExtensionAPI, type ExtensionContext,
} from '@earendil-works/pi-coding-agent';

type Policy = { default: number; overrides: Record<string, number> };
type Window = { provider: string; id: string; contextWindow: number };
const positive = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;

export function parsePolicy(json: string): Policy {
  let input: Policy;
  try { input = JSON.parse(json); }
  catch { throw new Error('invalid JSON'); }
  if (!input || !positive(input.default) || Object.keys(input).some(k => k !== 'default' && k !== 'overrides')) {
    throw new Error('expected a positive integer default and optional overrides');
  }
  const overrides = input.overrides === undefined ? {} : input.overrides;
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides) ||
      Object.entries(overrides).some(([k, value]) => !/^[^/\s]+(?:\/[^/\s]+)+$/.test(k) || !positive(value))) {
    throw new Error('overrides must map exact provider/model IDs to positive integers');
  }
  return { default: input.default, overrides };
}

export function effectiveWindow(model: Window, policy: Policy | undefined, settings: CompactionSettings): number {
  if (!policy) return model.contextWindow;
  const key = `${model.provider}/${model.id}`;
  const limit = Math.min(model.contextWindow, policy.overrides[key] ?? policy.default);
  if (settings.enabled !== false && limit < model.contextWindow) {
    const override = settings.modelOverrides?.[key];
    const reserve = override?.reserveTokens ?? settings.reserveTokens ?? DEFAULT_COMPACTION_SETTINGS.reserveTokens;
    const keep = override?.keepRecentTokens ?? settings.keepRecentTokens ?? DEFAULT_COMPACTION_SETTINGS.keepRecentTokens;
    if (limit <= reserve + keep) throw new Error('cap must exceed compaction reserveTokens + keepRecentTokens');
  }
  return limit;
}

// Only our own session copy can be raised on config change. Never annotate the registry.
const original = Symbol.for('pi-x.context.originalWindow');
type Selection = NonNullable<ExtensionContext['model']> & { [original]?: number };

export function installCap(pi: ExtensionAPI) {
  let policy: Policy | undefined;
  let applying = false;
  let lastWarning: string | undefined;

  async function apply(ctx: ExtensionContext) {
    const current: Selection | undefined = ctx.model;
    if (applying || !current) return;
    const file = join(getAgentDir(), 'context-cap.json');
    let warning: string | undefined;
    try {
      policy = parsePolicy(readFileSync(file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') policy = undefined;
      else warning = policy ? 'invalid file; retaining previous policy' : 'invalid file; no policy applied';
    }
    try {
      if (!policy && !current[original]) return;
      if (current.api === 'pi-virtual') throw new Error('virtual routing sets the physical window; cap not applied');
      const catalog = ctx.modelRegistry.find(current.provider, current.id);
      if (!positive(current.contextWindow) || !positive(catalog?.contextWindow)) {
        throw new Error('native window unknown; cap not applied');
      }
      const native = Math.min(current[original] ?? current.contextWindow, catalog.contextWindow);
      const target = effectiveWindow({ ...current, contextWindow: native }, policy, pi.getSettings().compaction ?? {});
      if (target === current.contextWindow) return;
      const copy: Selection = { ...current, contextWindow: target };
      if (target < native) Object.defineProperty(copy, original, { value: native });
      const effort = pi.getThinkingLevel();
      applying = true;
      if (!await pi.setModel(copy)) throw new Error('model not selectable; window unchanged');
      // Same-ID selection can reapply the model's configured default effort.
      if (ctx.model === copy && pi.getThinkingLevel() !== effort) pi.setThinkingLevel(effort);
    } catch (error) {
      warning = applying ? 'could not set session window; check model availability' : (error as Error).message;
    } finally {
      applying = false;
      if (warning && lastWarning !== warning) ctx.ui.notify(`context-cap.json: ${warning}`, 'warning');
      lastWarning = warning;
    }
  }

  pi.on('session_start', (_event, ctx) => apply(ctx));
  pi.on('model_select', (_event, ctx) => apply(ctx));
  // Pi omits model_select on same-ID reselection. Recheck before native preflight,
  // not on a steering message sent while a request is in flight.
  pi.on('input', async (_event, ctx) => { if (ctx.isIdle()) await apply(ctx); });
}
