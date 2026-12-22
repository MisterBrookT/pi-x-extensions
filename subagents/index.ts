// Pi extension: the `subagent` tool from the installed upstream pi-subagents package, behind the strict contract in
// contract.ts. The allowed agent names come from the environment; there is no default list.
import registerUpstream from "pi-subagents";
import { wrapSubagents } from "./wrap.ts";

const AGENTS_ENV = "SUBAGENT_ALLOWED_AGENTS";

export default function (pi: any) {
	const agents = (process.env[AGENTS_ENV] ?? "").split(",").map((name) => name.trim()).filter(Boolean);
	if (!agents.length) throw new Error(`${AGENTS_ENV} must list the allowed agent names, comma separated`);
	return wrapSubagents(pi, registerUpstream as never, { agents });
}
