import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Typed by the user (interactive, or the phone composer over rpc) and not one of 4u's own automated prompts.
 *  Same rule as account/usage.ts classify() for a user prompt (tests/foryou/prompt-origin-classify.test.mjs keeps them equal);
 *  that file reads phi.db, so plain Pi cannot import it. */
const isTyped = (prompt: string, source: string) => {
	const p = prompt.trimStart();
	if (p.startsWith("[4u:") || p.startsWith("[do] live ask")) return false;
	return source === "interactive" || source === "rpc";
};

const PHONE_INPUT_MS = 10_000;

/** Trust only the input that starts this run. Clear it even when the next run was started by a custom message. */
export function promptOrigin(pi: ExtensionAPI, legacyEvent?: () => string | undefined) {
	let pending: string | undefined, direct = false;
	let phone: { text: string; until: number } | undefined;
	const registered = new Set<string>();
	const subscribe = (name: string) => {
		if (registered.has(name)) return;
		registered.add(name);
		pi.events?.on(name, (data: unknown) => {
			const text = (data as { text?: unknown } | undefined)?.text;
			phone = typeof text === "string" ? { text, until: Date.now() + PHONE_INPUT_MS } : undefined;
		});
	};
	subscribe("phi:user-input");
	const bindLegacy = () => { const name = legacyEvent?.(); if (name) subscribe(name); };
	bindLegacy();
	pi.on("session_start", bindLegacy);
	pi.on("before_agent_start", e => {
		const child = !!process.env.PI_SUBAGENT_CHILD || Number(process.env.PI_SUBAGENT_DEPTH) > 0;
		direct = !child && e.messageType === "user" && pending !== undefined && pending === e.prompt;
		pending = undefined;
	});
	pi.on("agent_end", () => { direct = false; pending = undefined; });
	return {
		direct: () => direct,
		input(event: { text: string; source: string }, text: string, idle: boolean) {
			const fromPhone = event.source === "extension" && phone?.text === event.text && Date.now() <= phone.until;
			phone = undefined;
			const source = fromPhone ? "rpc" : event.source;
			pending = idle && isTyped(event.text, source) ? text : undefined;
		},
	};
}
