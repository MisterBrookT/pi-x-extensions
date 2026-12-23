import { broaderHistory } from "../history/store.ts";


import { columns, parseArgs, render, sessionLines } from "./time-report.ts";
import { indexAll, rowsSince } from "./time-store.ts";
import { devSections, devSummary, repoSections, type DevCache } from "./dev.ts";
import type { DevRepo } from "./dev-repos.ts";
import { macSections, macSummary, readMac, type MacSample, type ProcUsage } from "./mac.ts";
import { reportText } from "./report.ts";
import type { Section } from "./view.ts";
import { cpus } from "node:os";

const DAY = 86400_000;
export const VIEWS = ["dev", "agents", "mac", "rhythm"] as const;
/** What the Phi app adds to /health: the dev cache the runner fills, the configured repos, the per-session CPU rows, slash-command counts. */
export type HealthParts = { host?: Sources["host"]; dev?: () => DevCache | undefined; repos?: () => DevRepo[]; procUsage?: ProcUsage; usage?: () => string };
export type Sources = { dev: () => DevCache | undefined; mac: () => MacSample; repos?: () => DevRepo[]; usage?: () => string; agents: (args: string, now: number) => string[]; sessions: (now: number) => string[]; cores: number; host?: () => { running?: string; live?: string } };
const agentsLines = (args: string, now: number) => {
	if (!broaderHistory()) return ["Cross-session health history is disabled (PHI_HISTORY_ALL=1 opts in)."];
	const o = parseArgs(args), from = Math.min(columns(o.span, now)[0]!, now - DAY);
	indexAll(undefined, from); // only files touched in range; the first full index runs as a background job
	return render(rowsSince(from, o.repo), o, now);
};
/** The summary's session lines, from the index as it is (the health runner indexes the last day every ~10 min). */
const sessions24 = (now: number): string[] => sessionLines(rowsSince(now - DAY), { span: "month", repo: "" }, now);
export const indexDay = () => indexAll(undefined, Date.now() - DAY);
export const realSources = (p: HealthParts = {}): Sources => ({ dev: p.dev ?? (() => undefined), mac: () => readMac(p.procUsage), repos: p.repos, usage: p.usage, agents: agentsLines, sessions: sessions24, cores: cpus().length, host: p.host });
const NO_DEV = "No dev data: it is filled by the Phi app's health runner (GitHub CI and PR rows cached in phi.db); plain Pi does not run it.";
const NO_USAGE = "Slash-command usage counts are the Phi app's (phi.db); plain Pi does not count them.";
/** One line only when the terminal host runs an older build than live. */
export function hostLine(h: { running?: string; live?: string } | undefined): { red: boolean; text: string } | undefined {
	return h?.running && h.live && h.running !== h.live ? { red: true, text: `terminal host: on ${h.running}, live is ${h.live} (swaps when no tab is open)` } : undefined;
}

/** The agents line for the summary: sessions under 60% agent time in the last 24 h. */
function agentsSummary(lines: string[]): { red: boolean; text: string } {
	const rows = lines.slice(2).filter(l => l.length > 30), slow = rows.filter(l => !/\sok$/.test(l));
	return { red: false, text: rows.length ? `agents: ${rows.length} sessions in 24 h, ${slow.length} under 60% agent time${slow[0] ? ` (worst: ${slow[0].slice(0, 16).trim()})` : ""}` : "agents: no session with 5 min of work in 24 h" };
}

/** `/health [view] [args]` -> sections. */
export function view(args: string, src: Sources = realSources(), now = Date.now()): Section[] {
	const devRepos = () => src.repos?.() ?? [];
	const [w = "", ...rest] = String(args ?? "").trim().split(/\s+/), more = rest.join(" ");
	const safe = (f: () => Section[]): Section[] => { try { return f(); } catch (e) { return [{ title: "Error", red: true, lines: [String((e as Error)?.message ?? e)] }]; } };
	if (w === "dev") return safe(() => devSections(src.dev(), now, devRepos(), src.repos || src.dev() ? undefined : NO_DEV));
	if (w === "mac") return safe(() => macSections(src.mac(), src.cores));
	if (w === "agents") return safe(() => [{ title: "Agents", lines: more === "usage" ? (src.usage?.() ?? NO_USAGE).split("\n") : src.agents(more, now) }]);
	if (w === "rhythm") return safe(() => [{ title: "Rhythm", lines: reportText(Math.min(90, Math.max(1, parseInt(more, 10) || 14)), now).split("\n") }]);
	if (w && devRepos().some(r => r.name.toLowerCase() === w.toLowerCase())) return safe(() => repoSections(w, src.dev(), now, devRepos()));
	if (w) return [{ title: `Unknown view ${w}`, lines: [usage(devRepos())] }];
	const parts = [
		(() => { try { return devSummary(src.dev(), now, devRepos()); } catch (e) { return { red: true, text: `dev: failed (${(e as Error).message})` }; } })(),
		(() => { try { return broaderHistory() ? agentsSummary(src.sessions(now)) : { red: false, text: "agents: cross-session history disabled" }; } catch (e) { return { red: false, text: `agents: failed (${(e as Error).message})` }; } })(),
		(() => { try { return macSummary(src.mac(), src.cores); } catch (e) { return { red: true, text: `mac: failed (${(e as Error).message})` }; } })(),
		(() => { try { return hostLine(src.host?.()); } catch { return undefined; } })(),
	].filter((p): p is { red: boolean; text: string } => !!p).sort((a, b) => Number(b.red) - Number(a.red));
	return [{ title: "Health", lines: [...parts.map(p => `${p.red ? "✗" : "-"} ${p.text}`), "", usage(devRepos())] }];
}
export const usage = (repos: DevRepo[] = []) => `/health dev | /health <repo> (${repos.map(r => r.name).join(", ")}) | /health agents [week|day] [repo] | /health mac | /health rhythm [days]`;
