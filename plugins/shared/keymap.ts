

type KeyContext = "global" | "empty-input";
export interface KeyBinding { key: string; context: KeyContext; owner: string; does: string }

export const KEYMAP: KeyBinding[] = [
	{ key: "left", context: "empty-input", owner: "pi-subagents", does: "select the subagent line" },
	{ key: "ctrl+alt+f", context: "global", owner: "pi-subagents", does: "open the subagent fleet inspector" },
	{ key: "alt+e", context: "global", owner: "context", does: "export the system prompt" },
];
/** A plugin's own keys (a /reload replaces them: same key and context). */
export function registerKeys(list: KeyBinding[]): void {
	for (const k of list) { const i = KEYMAP.findIndex(x => x.key === k.key && x.context === k.context && x.owner === k.owner); if (i >= 0) KEYMAP[i] = k; else KEYMAP.push(k); }
}
