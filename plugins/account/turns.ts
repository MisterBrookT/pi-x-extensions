

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { classify, fromMessage, record, type Trigger } from "./usage.ts";
import { lastAccountUsed } from "./accounts.ts";

export default function usage(pi: ExtensionAPI, opts: { write?: typeof record } = {}) {
	const write = opts.write ?? record;
	let trigger: Trigger = "unknown", lastSource: string | undefined, turn = 0;
	pi.on("input", e => { lastSource = e.source; return { action: "continue" as const }; });
	pi.on("before_agent_start", (e: any) => {
		trigger = e.messageType === "custom" ? classify({ messageType: "custom", customType: String(e.message?.customType ?? "") }) : classify({ messageType: "user", prompt: String(e.prompt ?? ""), source: lastSource });
		lastSource = undefined; turn = 0;
	});
	pi.on("turn_end", (e: any, ctx: any) => {
		const m = e.message;
		if (m?.role !== "assistant") return;
		const session = String(pi.getSessionName?.() ?? ctx?.sessionManager?.getSessionId?.() ?? "unknown");
		const id = ctx?.sessionManager?.getSessionId?.();
		const account = id && m.provider === "phi-codex" ? lastAccountUsed(id, "codex") : undefined;
		try {
			const r = fromMessage(m, { session, trigger, turn: turn++, account });
			write(r);
		} catch { /* recording must never break a turn */ }
	});
}
