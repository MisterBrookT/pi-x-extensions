// Profile-local account usage and optional routing.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { accountActive, activation, type Activation } from "./opt-in.ts";
import { roleModelsEnabled } from "../shared/role-models.ts";
import chain from "./chain.ts";
import turns from "./turns.ts";
import defaultGuard from "./default-guard.ts";
import { accountReport, accountTable, tableRows } from "./account-table.ts";
import { readAccounts } from "./store.ts";

const MSG = "phi-account";
/** pi-extensions' question "which Codex login is active?": generate_image and others run `codex` with it. */
export const CODEX_HOME_QUERY = "pi-extensions:codex-home:query";

type AccountCommandOptions = { activation?: Activation; refresh?: () => Promise<string>; cached?: () => string };

function accountTableCached(): string {
	return accountTable(tableRows());
}

export default function account(pi: ExtensionAPI, options: AccountCommandOptions = {}) {
	if (!accountActive(activation(pi, options.activation))) return;
	if (roleModelsEnabled()) chain(pi);
	turns(pi);
	defaultGuard(pi);
	// The active Codex home: the first enabled Codex account with its own dir. Absent = the caller uses CODEX_HOME or the CLI default.
	pi.events?.on?.(CODEX_HOME_QUERY, (bag: unknown) => {
		try { (bag as { home?: string }).home = readAccounts().find(x => x.provider === "codex" && x.dir && !x.disabled)?.dir; } catch { /* a bad config: no answer, the caller falls back */ }
	});

	const send = (text: string) => pi.sendMessage({ customType: MSG, content: text, display: true, details: { text } }, { triggerTurn: false });
	const refresh = options.refresh ?? accountReport;
	pi.registerCommand?.("account", { description: "Accounts: state, 5h/7d % left and resets, login end dates, sign-in commands", handler: async () => {
		const cached = options.cached?.() ?? accountTableCached();
		send(`${cached}\n\nChecking accounts…`);
		void Promise.resolve().then(() => refresh()).then(send).catch((e: any) => send(`account report failed: ${e?.message ?? e}`));
	} });
	pi.on("context", (event: any) => {
		const kept = event.messages.filter((m: any) => m?.customType !== MSG);
		return kept.length === event.messages.length ? undefined : { messages: kept };
	});
}
