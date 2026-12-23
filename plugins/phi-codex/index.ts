import { accountActive, activation, type Activation } from "../account/opt-in.ts";
import { quiet } from "../shared/host-services.ts";
import { piAi } from "../shared/pi-ai.ts";
// phi-codex: Pi's own OpenAI Codex models and stream, with the login of the account each request is given
// (account/route-decide.ts) out of several local Codex CLI homes, one per ChatGPT account. This plugin sends and reports
// the answer; it never picks or rests an account. ChatGPT plans only, never a
// paid API key or credits. The built-in openai-codex provider stays untouched (rollback = switch the model back).
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { type Account, accounts, markAlive, markDead, routable } from "../account/accounts.ts";
import { classifyCodex } from "../shared/route-outcome.ts";
import { accountOrder, reportAnswer } from "../account/route-log.ts";
import { codexToken } from "./codex-auth.ts";

export const PROVIDER_ID = "phi-codex";
type CodexStream = (model: any, context: any, options: any) => AsyncIterable<any>;
let codexStreamSimple: CodexStream | undefined;
const loadCodexStream = async (): Promise<CodexStream> => codexStreamSimple ??= (await piAi("api/openai-codex-responses.js")).streamSimple;
const loadNativeCodex = async () => (await piAi("providers/openai-codex.js")).openaiCodexProvider();
const homeOf = (a: Account) => a.dir!;

/** A ChatGPT usage limit another account can serve. Not overload, not auth, not bad requests. */
export const isCodexQuota = (message: string): boolean => classifyCodex(message).kind === "limit";

type Deps = { accounts: () => Account[]; order: (model: string, session?: string) => string[]; report: typeof reportAnswer; token: (home: string, signal?: AbortSignal, email?: string) => Promise<string>; inner?: CodexStream };
const defaults: Deps = { accounts: () => accounts("codex").filter(a => routable(a)), order: (model, session) => accountOrder(model, "codex", session), report: reportAnswer, token: (home, signal, email) => codexToken(home, { signal, expect: { email } }) };

/**
 * Send to the accounts the decision named, in its order (account/route-decide.ts), and report each answer. Only an error
 * before any output, that is a usage limit, a refused login (the account is marked dead) or an unreadable login, moves on to the next account.
 */
export function createPhiCodexStream(deps: Partial<Deps> = {}) {
	const d = { ...defaults, ...deps };
	return (model: any, context: any, options: any = {}) => {
		const out = createAssistantMessageEventStream();
		void quiet(() => (async () => {
			const session = options?.sessionId as string | undefined;
			// The account layer, the same for Auto and a picked model (account/route-log.ts accountOrder).
			const modelKey = `${model.provider}/${model.id}`, known = new Map(d.accounts().map(a => [a.id, a]));
			const order = d.order(modelKey, session).flatMap(id => known.get(id) ?? []);
			const report = (id: string, outcome: Parameters<typeof reportAnswer>[4]) => d.report(modelKey, "codex", session, id, outcome);
			let last: any;
			for (let i = 0; i < order.length; i++) {
				const account = order[i]!, more = i < order.length - 1;
				let apiKey: string;
				try { apiKey = await d.token(homeOf(account), options?.signal, account.email); }
				catch (e) {
					if (!options?.signal?.aborted) report(account.id, { kind: "auth", scope: "account", reason: "token" });
					last = { type: "error", reason: "error", error: errorMessage(model, String((e as Error).message)) }; continue;
				}
				// With another account left, a usage limit fails fast here instead of sleeping in Pi's retry loop.
				const inner = (d.inner ?? await loadCodexStream())({ ...model, provider: "openai-codex" }, context, { ...options, apiKey, ...(more ? { maxRetries: 0 } : {}) });
				let forwarded = false, rotate = false;
				for await (const ev of inner as AsyncIterable<any>) {
					if (!forwarded && ev.type === "error") {
						const outcome = classifyCodex(String(ev.error?.errorMessage ?? ""));
						if (!options?.signal?.aborted && (outcome.kind === "limit" || outcome.kind === "auth")) {
							report(account.id, outcome);

							if (outcome.kind === "auth") markDead(account);
							if (more) { rotate = true; break; }
						}
					}
					forwarded = true;
					out.push(relabel(ev, model.provider));
					if (ev.type === "done") { report(account.id, { kind: "ok" }); markAlive(account.id); }
				}
				if (!rotate) { out.end(); return; }
			}
			out.push(last ?? { type: "error", reason: "error", error: errorMessage(model, "phi-codex: no authorized ChatGPT account ready") });
			out.end();
		})());
		return out;
	};
}

const relabel = (ev: any, provider: string) => {
	for (const k of ["partial", "message", "error"]) if (ev[k] && typeof ev[k] === "object") ev[k] = { ...ev[k], provider };
	return ev;
};
const errorMessage = (model: any, text: string) => ({
	role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, stopReason: "error", errorMessage: text, timestamp: Date.now(),
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
});

export default async function (pi: ExtensionAPI, options: { activation?: Activation; loadModels?: () => Promise<any[]> } = {}) {
	const policy = activation(pi, options.activation);
	if (policy.codex !== true) return;
	const aggregate = accountActive(policy);
	const native = await loadNativeCodex();
	const codexModels = await (options.loadModels?.() ?? Promise.resolve(native.getModels()));
	const getModels = () => codexModels.map((m: any) => ({ ...m, provider: PROVIDER_ID, name: `${m.name} (phi)` }));
	const provider = { ...native, id: PROVIDER_ID, name: "ChatGPT (phi)", getModels, getAllModels: getModels };
	if (!aggregate) {
		// The native provider's OAuth credential is keyed by this id, not openai-codex.
		// OAuth status only checks the stored credential type; refresh belongs to request-time auth.
		pi.registerProvider(provider);
	} else {
		const routed = createPhiCodexStream();
		const ready = () => accounts("codex").some(a => routable(a));
		pi.registerProvider({ ...provider, name: "ChatGPT accounts (phi)", auth: { apiKey: {
			name: "Authorized Codex accounts",
			async check() { return ready() ? { type: "api_key" as const, source: "Codex accounts" } : undefined; },
			async resolve() {
				if (!ready()) throw new Error("phi-codex: no authorized ChatGPT account ready");
				return { auth: { apiKey: "per-request" }, source: "Codex accounts" };
			},
		} }, streamSimple: routed, stream: routed } as any);
	}
	// Pi keeps Codex WebSockets open for reuse; close them when the session ends.
	pi.on("session_shutdown", async () => { try { (await piAi("api/openai-codex-responses.js")).closeOpenAICodexWebSocketSessions?.(); } catch { /* best effort */ } });

	// Usage is read by the always-running hub service (usage.ts), not by each session.
}
