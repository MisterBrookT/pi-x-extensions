// The Claude half of the usage poll. One process runs it: the always-running hub service (remote/hub/hub-service.ts).
import { refreshUsage, storedClaudeToken, type Account } from "../account/accounts.ts";



export const pollAccountUsage = (signal: AbortSignal, deps: { fetch?: typeof fetch; now?: () => number; minAgeMs?: number } = {}) =>
	refreshUsage({ signal, fetch: deps.fetch, minAgeMs: deps.minAgeMs, token: async (a: Account) => {
		const t = await storedClaudeToken(a);
		if (t.expires <= (deps.now ?? Date.now)()) throw new Error("login expired");
		return t.value;
	} });
