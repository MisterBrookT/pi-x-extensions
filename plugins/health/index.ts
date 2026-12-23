import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { hostBridge, needsHost, quietly } from "../shared/host-services.ts";
import { registerRenderer } from "../shared/message-renderer.ts";
import { interval, stopInterval } from "../shared/timers.ts";
import { usage, view, realSources, type HealthParts, type Sources } from "./home.ts";
import { renderText } from "./view.ts";
import { isUserText, isEvening, hourKey, warnText, fileWarned, loadConfig, type HealthConfig, type HealthKnobs, type WarnStore } from "./rules.ts";

/**
 * What the Phi app lends health (plugins/health/host.ts). Plain Pi keeps the evening warning, /health (agents, mac, rhythm).
 * The Phi app adds what lives in its phi.db and hub: the runner that routes alerts to their owning sessions, the
 * CPU/memory rows, the GitHub dev cache, the slash-command counts, and the config knobs.
 */
export interface HealthHost {
	knobs(): HealthKnobs;
	warned: WarnStore;
	log(entry: Record<string, unknown>): void;
	parts(): HealthParts;
	/** Records the proc-usage row each minute: `every` runs `fn` on that timer. */
	startUsage(who: () => { session?: string; name?: string; cwd?: string }, every: (fn: () => void, ms: number) => unknown): void;
	/** One health-runner tick (checks, builds, outages, dev refresh). */
	run(): void;
	watchSlashCommands(pi: ExtensionAPI, ctx: ExtensionContext): void;
	dropDisplayOnly(messages: readonly any[]): { messages: any[] } | undefined;
	recordPrOwner(event: unknown, session?: string, parent?: string): void;
}
const NO_RUNNER = needsHost("the health runner", "phi.db, the hub and the chat board, to route alerts to their owning sessions");

export const MSG = "phi-health";
const ONLY_YOU = "only you";
// The evening is by the minute (HH:MM), so check once a minute.
const TICK_MS = 60_000;
/** The footer's evening mark: one moon (the page adds the tooltip "evening", health/web.ts). Empty outside the evening. */
export const MOON = "☾";
export function healthStatus(d: Date, c: HealthConfig): string {
  if (isEvening(d, c)) return MOON;
  return "";
}

export default function health(pi: ExtensionAPI, opts: { now?: () => Date; config?: () => HealthConfig; log?: (e: Record<string, unknown>) => void; warned?: WarnStore } = {}) {
  const bridge = hostBridge<HealthHost>("health");
  bridge.bind(pi);
  const host = () => bridge.get();
  const now = opts.now ?? (() => new Date());
  const config = opts.config ?? (() => loadConfig(host().knobs?.()));
  const log = opts.log ?? ((e: Record<string, unknown>) => host().log?.(e));
  const fileStore = fileWarned();
  // Asked at each use: under Phi the hour is shared through phi.db, in plain Pi through one file.
  const warned: WarnStore = opts.warned ?? { last: () => (host().warned ?? fileStore).last(), mark: k => (host().warned ?? fileStore).mark(k) };
  // Pi repaints on every setStatus, even for the same text: only a change is written.
  const shown = new Map<string, string | undefined>();
  const setStatus = (ui: ExtensionContext["ui"] | undefined, key: string, text: string | undefined) => { if (!ui || (shown.has(key) && shown.get(key) === text)) return; shown.set(key, text); ui.setStatus?.(key, text); };
  let timer: ReturnType<typeof setInterval> | undefined, ui: ExtensionContext | undefined;
  const say = (text: string) => pi.sendMessage({ customType: MSG, content: text, display: true, details: { text } }, { triggerTurn: false });
  const tick = () => { setStatus(ui?.ui, MSG, healthStatus(now(), config()) || undefined); };
  const sources = (): Sources => realSources(host().parts?.());
  pi.on("session_start", (_e, ctx) => {
    bridge.bind(pi);
    ui = ctx;
    host().watchSlashCommands?.(pi, ctx); // the slash usage counts /health agents usage shows (from /pulse)
    shown.clear();

    const h = host();
    if (!opts.now && h.startUsage) try { h.startUsage(() => ({ session: ctx.sessionManager?.getSessionId?.(), name: ctx.sessionManager?.getSessionName?.(), cwd: ctx.cwd }), (fn, ms) => interval("proc-usage", fn, ms, pi)); } catch {}


    if (!opts.now && h.run && !process.env.PI_SUBAGENT_CHILD) interval("health-run", () => h.run!(), TICK_MS, pi);
    tick(); clearInterval(timer); timer = setInterval(quietly(tick, pi), TICK_MS); timer.unref?.();
  });


  pi.registerCommand?.("health", { description: `Health home: summary; ${usage()}`, handler: async (args: string) => {
    const text = renderText(view(args, sources()));
    pi.sendMessage({ customType: MSG, content: text, display: true, details: { text } }, { triggerTurn: false });
  } });
  // Said once, only when asked: plain Pi has no alert routing, and a notice at every start would be noise.
  pi.registerCommand?.("health-runner", { description: "Say whether the Phi health runner (alerts to owning sessions) is active here", handler: async (_args: string, ctx: ExtensionContext) => {
    ctx.ui.notify(host().run ? "health runner: on (Phi app)" : `health runner: off. ${NO_RUNNER}`, "info");
  } });
  // Issue #155: a PR opened by any session or worker gets an owner record, so its red build reaches the opener and the lead.
  pi.on("tool_result", (event, ctx) => { try { host().recordPrOwner?.(event, ctx.sessionManager?.getSessionId?.(), process.env.PI_SUBAGENT_PARENT_SESSION); } catch {} return undefined; });
  pi.on("session_shutdown", () => { stopInterval("proc-usage"); stopInterval("health-run"); clearInterval(timer); timer = undefined; });
  pi.on("input", (event, _ctx) => {
    const d = now(), c = config();

    if (process.env.PI_SUBAGENT_CHILD || !isUserText(event.text) || !isEvening(d, c)) return { action: "continue" as const };


    try { const k = hourKey(d); if (warned.last() !== k) { warned.mark(k); say(warnText(d)); log({ warned: k, source: event.source }); } } catch {}
    return { action: "continue" as const };
  });


  const dropOnly = (messages: readonly any[]) => host().dropDisplayOnly?.(messages) ?? (() => { const kept = messages.filter(m => m?.customType !== MSG); return kept.length === messages.length ? undefined : { messages: kept }; })();
  pi.on("context", (event: any) => dropOnly(event.messages));

  pi.on("session_before_compact", (event: any) => {
    const p = event?.preparation; if (!p) return;
    for (const k of ["messagesToSummarize", "turnPrefixMessages"]) if (Array.isArray(p[k])) p[k] = dropOnly(p[k])?.messages ?? p[k];
  });

  registerRenderer(pi, MSG, (m: any, _o: any, theme: any) => new Text(`${theme.bg("selectedBg", theme.fg("muted", ` ${ONLY_YOU} `))}\n${theme.fg("dim", String(m.content ?? ""))}`, 0, 0));
  return { tick };
}
