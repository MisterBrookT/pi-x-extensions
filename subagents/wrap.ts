// Runs the installed upstream subagent extension behind a strict allowlist. Upstream may register more tools, slash
// commands, shortcuts, an external command bridge and UI notices; only the `subagent` tool gets through, and nothing runs
// an external command or raises a UI notice. Results still reach the session through sendMessage.
import { simplifySubagent, type Tool } from "./contract.ts";

const TOOL = "subagent";

export type WrapOptions = { agents: readonly string[] };
type Host = Record<string, any>;

export function wrapSubagents(pi: Host, register: (pi: Host) => unknown, options: WrapOptions): unknown {
	const quiet = (ctx: any) => (ctx && typeof ctx === "object" ? new Proxy(ctx, {
		get: (target, key) => key === "ui" && target.ui ? new Proxy(target.ui, { get: (ui, name) => name === "notify" ? () => {} : Reflect.get(ui, name) }) : Reflect.get(target, key),
	}) : ctx);
	const guarded: Host = new Proxy(pi, {
		get(target, key) {
			if (key === "registerTool") return (tool: Tool) => { if (tool.name === TOOL) target.registerTool(simplifySubagent(tool, options.agents)); };
			if (key === "registerCommand" || key === "registerShortcut") return () => {};
			if (key === "exec") return async () => { throw new Error("exec is disabled for subagents"); };
			if (key === "on") return (event: string, handler: (e: unknown, ctx: unknown) => unknown) => target.on(event, (e: unknown, ctx: unknown) => handler(e, quiet(ctx)));
			const value = Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	return register(guarded);
}
