// The model-facing `subagent` contract: start, status, steer, stop. Each call is checked here and translated into one request
// for the upstream tool. The caller names the allowed agents; this file has no agent names of its own.
export type Tool = {
	name: string;
	description: string;
	parameters: unknown;
	execute: (id: string, params: any, signal?: AbortSignal, update?: unknown, ctx?: unknown) => unknown;
	[key: string]: unknown;
};

const ACTIONS = ["start", "status", "steer", "stop"];
const CONTEXTS = ["fresh", "fork"];
const FIELDS = new Set(["action", "tasks", "worktree", "context", "id", "message", "index"]);
const TASK_FIELDS = new Set(["agent", "task"]);

const requireAgents = (agents: readonly string[]) => {
	if (!agents.length) throw new Error("subagents need at least one allowed agent");
};

/** JSON schema of the tool's arguments; `agent` is limited to the allowed names. */
export function subagentParameters(agents: readonly string[]) {
	requireAgents(agents);
	return {
		type: "object",
		additionalProperties: false,
		required: ["action"],
		properties: {
			action: { type: "string", enum: ACTIONS, description: "start: launch tasks in the background. status: no id lists runs, with id shows one run. steer: send guidance to a run. stop: stop a run." },
			tasks: { type: "array", minItems: 1, description: "For start: one task, or independent tasks to run in parallel.", items: {
				type: "object", additionalProperties: false, required: ["agent", "task"],
				properties: { agent: { type: "string", enum: [...agents] }, task: { type: "string", minLength: 1, description: "Task and relevant context." } },
			} },
			worktree: { type: "boolean", description: "For start: isolate tasks in git worktrees." },
			context: { type: "string", enum: CONTEXTS, description: "For start: fresh task-only context (default), or fork the parent conversation." },
			id: { type: "string", minLength: 1, description: "Run id returned by start. Required for steer and stop." },
			message: { type: "string", minLength: 1, description: "For steer: the new guidance." },
			index: { type: "integer", minimum: 0, description: "Optional zero-based child index within a parallel run (status, steer)." },
		},
	};
}

/** Check one call against the contract and return the upstream request. Anything outside the contract throws. */
export function subagentRequest(params: unknown, agents: readonly string[]): Record<string, unknown> {
	requireAgents(agents);
	if (!params || typeof params !== "object" || Array.isArray(params)) throw new Error("subagent arguments must be an object");
	const input = params as Record<string, unknown>;
	for (const key of Object.keys(input)) if (!FIELDS.has(key)) throw new Error(`Unsupported subagent field: ${key}`);
	const { action, tasks, worktree, context, id, message, index } = input;
	if (typeof action !== "string" || !ACTIONS.includes(action)) throw new Error(`action must be one of: ${ACTIONS.join(", ")}`);
	if (index !== undefined && (!Number.isInteger(index) || (index as number) < 0)) throw new Error("index must be a nonnegative integer");
	if (id !== undefined && (typeof id !== "string" || !id.trim())) throw new Error("id must be nonempty");
	if (action === "start") {
		if (id !== undefined || message !== undefined || index !== undefined) throw new Error("start accepts only tasks, worktree and context");
		if (worktree !== undefined && typeof worktree !== "boolean") throw new Error("worktree must be a boolean");
		if (context !== undefined && !CONTEXTS.includes(context as string)) throw new Error("context must be fresh or fork");
		if (!Array.isArray(tasks) || !tasks.length) throw new Error("start requires at least one task");
		const children = tasks.map((item, i) => {
			if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).some((k) => !TASK_FIELDS.has(k))) throw new Error("Each task accepts only agent and task");
			if (typeof item.agent !== "string" || typeof item.task !== "string" || !item.task.trim()) throw new Error("Each task requires agent and a nonempty task");
			if (!agents.includes(item.agent)) throw new Error(`not an allowed agent: ${item.agent}`);
			return { key: `task-${i + 1}`, agent: item.agent, task: item.task };
		});
		const shared = { async: true, context: context ?? "fresh", ...(worktree === undefined ? {} : { worktree }) };
		if (children.length === 1) return { agent: children[0].agent, task: children[0].task, ...shared };
		// JSON text keeps task strings as data; they are never executable.
		return { options: { script: `return await runs.all(${JSON.stringify(children)});` }, ...shared };
	}
	if (tasks !== undefined || worktree !== undefined || context !== undefined) throw new Error("tasks, worktree and context are only valid for start");
	if (action === "status") {
		if (message !== undefined) throw new Error("message is only valid for steer");
		if (id === undefined && index !== undefined) throw new Error("status index requires a run id");
		return id === undefined ? { action: "status", view: "fleet" } : { action: "status", id, view: "transcript", ...(index === undefined ? {} : { index }) };
	}
	if (id === undefined) throw new Error(`${action} requires a run id`);
	if (action === "steer") {
		if (typeof message !== "string" || !message.trim()) throw new Error("steer requires a message");
		return { action: "steer", id, message, ...(index === undefined ? {} : { index }) };
	}
	if (message !== undefined || index !== undefined) throw new Error("stop takes only an id");
	return { action: "stop", id };
}

/** The upstream tool with this contract's schema and a short description; execution passes through unchanged. */
export function simplifySubagent(tool: Tool, agents: readonly string[]): Tool {
	return {
		...tool,
		parameters: subagentParameters(agents),
		description: `Delegate tasks to child agents. Allowed agents: ${agents.join(", ")}. Children run in the background; completion is reported back to this session. Delegation does not grant permission, and stop or steer do not undo work already done.`,
		prepareArguments: undefined,
		renderCall: undefined,
		execute: (id, params, signal, update, ctx) => tool.execute(id, subagentRequest(params, agents), signal, update, ctx),
	};
}
