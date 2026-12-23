import { dataDir } from "./store.ts";
// usage: record token usage per session, model and turn, tagged by what woke the run, and report which triggers burn most.
// Recording only: nothing here changes coordination. Unknown stays "unknown"; missing counts stay absent, never 0.
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

export type Trigger = "user" | "hourly-review" | "filter-batch" | "wait-check" | "chat-note" | "watchdog" | "reload-resume" | "background-job" | "loop" | "foryou-note" | "unknown" | `custom:${string}`;

export interface TurnRecord {
	at: string; session: string; trigger: Trigger; provider: string; model: string; turn: number;
	input?: number; output?: number; cacheRead?: number; cacheWrite?: number; total?: number; cost?: number;
	account?: string; stop?: string; limited?: boolean;
	/** hop = the response only coordinated (no tools, or only chat/todo/question); work = it called any other tool. */
	part?: "hop" | "work";
}

/** Tools that only pass messages or bookkeeping between sessions: a response using only these is overhead, not work. */
const COORDINATION_TOOLS = new Set(["chat", "todo", "question"]);
export function partOf(m: any): "hop" | "work" {
	const tools = (Array.isArray(m?.content) ? m.content : []).filter((c: any) => c?.type === "toolCall").map((c: any) => String(c.name));
	return tools.every((t: string) => COORDINATION_TOOLS.has(t)) ? "hop" : "work";
}

/** @public used by tests via jiti */
export const file = () => join(dataDir(), "usage-turns.jsonl");

const CUSTOM: Record<string, Trigger> = {
	"phi-chat": "chat-note", "phi-chat-check": "wait-check", "phi-watchdog": "watchdog", "phi-resume": "reload-resume",
	"phi-background": "background-job", "phi-background-health": "background-job", "phi-loop": "loop", "phi-foryou-note": "foryou-note", "phi-note": "foryou-note",
};

/** What started a run: a custom message type, or a user prompt (text prefixes mark 4u's automated prompts). */
export function classify(start: { messageType: "user"; prompt: string; source?: string } | { messageType: "custom"; customType: string }): Trigger {
	if (start.messageType === "custom") return CUSTOM[start.customType] ?? `custom:${start.customType}`;
	const p = start.prompt.trimStart();
	if (p.startsWith("[4u: hourly review")) return "hourly-review";
	if (p.startsWith("[4u: new messages")) return "filter-batch";
	if (p.startsWith("[4u:") || p.startsWith("[do] live ask")) return "foryou-note";

	return start.source === "interactive" || start.source === "rpc" ? "user" : "unknown";
}

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : undefined;

/** One record from an assistant message. Token fields the provider did not report are left out. */
export function fromMessage(m: any, o: { session: string; trigger: Trigger; turn: number; account?: string; at?: Date }): TurnRecord {
	const u = m?.usage ?? {};
	const r: TurnRecord = { at: (o.at ?? new Date()).toISOString(), session: o.session, trigger: o.trigger, provider: String(m?.provider ?? "unknown"), model: String(m?.model ?? "unknown"), turn: o.turn };
	for (const [k, v] of [["input", u.input], ["output", u.output], ["cacheRead", u.cacheRead], ["cacheWrite", u.cacheWrite], ["total", u.totalTokens], ["cost", u.cost?.total]] as const) { const n = num(v); if (n !== undefined) (r as any)[k] = n; }
	if (o.account) r.account = o.account;
	r.part = partOf(m);
	if (m?.stopReason) r.stop = String(m.stopReason);
	if (m?.stopReason === "error" && /\b429\b|rate.?limit|quota|usage limit/i.test(String(m?.errorMessage ?? ""))) r.limited = true;
	return r;
}

export function record(r: TurnRecord, path = file()): void {
	mkdirSync(dirname(path), { recursive: true });
	appendFileSync(path, JSON.stringify(r) + "\n", { mode: 0o600 });
}
