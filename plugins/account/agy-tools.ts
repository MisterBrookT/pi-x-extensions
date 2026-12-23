

import { logAdd } from "./store.ts";

export const AGY_PROVIDER = "antigravity-acp";
export const NO_TOOLS = "agy request carried no tools; refusing to answer tool-less";
const FIRST_NAMES = 5;

/** A payload pi-agy-acp rejects with `message` (its validateReplacement reads `model` first). */
export const refusal = (message: string) => ({ get model(): string { throw new Error(message); }, messages: [] });

/** One log row per agy request; returns a refusal when the request carried no tools but the session has some. */
export function agyRequest(payload: unknown, o: { session: string; active: number; first: boolean; onRefuse?: () => void }): unknown {
	const p = (payload ?? {}) as { model?: unknown; tools?: unknown };
	const names = Array.isArray(p.tools) ? p.tools.map((t: { name?: unknown }) => String(t?.name)) : [];
	const refused = !names.length && o.active > 0;
	try {
		logAdd("agy-request", { session: o.session, model: p.model, tools: names.length, first: names.slice(0, FIRST_NAMES), active: o.active, newConversation: o.first, ...(refused ? { refused: true } : {}) });
	} catch { /* a log row never blocks a request */ }
	if (!refused) return undefined;
	o.onRefuse?.();
	return refusal(NO_TOOLS);
}
