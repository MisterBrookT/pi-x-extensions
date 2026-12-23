

import { readFileSync } from "node:fs";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const settingsPath = () => join(getAgentDir(), "settings.json");
type Default = { provider?: string; model?: string };
const read = (p: string): Record<string, any> | undefined => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return undefined; } };
const readDefault = (p = settingsPath()): Default => { const s = read(p); return { provider: s?.defaultProvider, model: s?.defaultModel }; };

/** The error for a default provider Pi does not know, naming the fix; undefined when it is known (or unset). */
export function unknownDefault(d: Default, find: (provider: string, id: string) => unknown, hasProvider: (provider: string) => boolean): string | undefined {
	if (!d.provider || hasProvider(d.provider) || (d.model && find(d.provider, d.model))) return undefined;
	return `settings.json defaultProvider "${d.provider}" is not a known provider. Choose a configured provider in ${settingsPath()}.`;
}

export default function defaultGuard(pi: ExtensionAPI) {
	pi.on("session_start", (_e: any, ctx: any) => {
		const reg = ctx?.modelRegistry, all = (reg?.getAll?.() ?? []) as { provider: string }[];
		const msg = reg && unknownDefault(readDefault(), (p, id) => reg.find?.(p, id), p => all.some(m => m.provider === p));
		if (msg) ctx.ui?.notify?.(msg, "error");
	});
}
