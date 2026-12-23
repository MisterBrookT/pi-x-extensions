import { pluginEligibility } from "../shared/model-scope.ts";


import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Agents, Role } from "./config.ts";
import { loadAgents, promptText } from "./config.ts";
import { registerRun, type Hub } from "./run.ts";
import { CLAIM_GRACE_MS, DESK, DESK_TICK_MS, META } from "./desk-roles.ts";
import { nameOfSession, send } from "../chat/chat.ts";
import { hostBridge, needsHost } from "../shared/host-services.ts";
import { interval } from "../shared/timers.ts";
import { launchModelPinned, pickForRole, readRoleModels, roleModelsEnabled, ROLE_ELIGIBILITY, type RoleEligibility } from "../shared/role-models.ts";

const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const ENTRY = "phi-agent";

/**
 * What the Phi app lends agents (plugins/agents/host.ts). Roles (prompt, tools, model) are plain Pi and need none of it.
 * The desk (one session above the metas, claimed in phi.db and linked through the hub's board), workflows (`/run`, run in
 * the hub) and the refusal to claim a role in the real ~/.phi from a check are the Phi app's.
 */
export interface AgentsHost {
	hub: Hub;
	workflowsOn(): boolean;
	/** Why a desk or meta role may not be taken here (a check against the real ~/.phi), or undefined. */
	homeRefusal(envRole?: string): string | undefined;
	desk: {
		now(): string | undefined; claimedAt(): number | undefined; claim(id: string): string | undefined; leave(id: string): void;
		isLive(hub: Hub, id: string): Promise<boolean>; linkMetas(hub: Hub, desk: string): Promise<number>; linkUnderDesk(hub: Hub, me: string): Promise<boolean>;
	};
}
const NO_DESK = needsHost("the desk and meta roles' board", "the hub's session list and the desk claim");
const NO_WORKFLOWS = needsHost("/run workflows", "the hub that runs them");

interface Applied { name: string; role: Role; prompt?: string; allTools?: string[] }

export default function agents(pi: ExtensionAPI, load: () => Promise<Agents> = () => loadAgents(), run?: { host?: Partial<AgentsHost>; hub?: Hub; on?: () => boolean; deskTickMs?: number; claimGraceMs?: number; tell?: (to: string, text: string) => void }) {
	const deskTickMs = run?.deskTickMs ?? DESK_TICK_MS, grace = run?.claimGraceMs ?? CLAIM_GRACE_MS;

	const tell = run?.tell ?? ((id: string, text: string) => { const me = nameOfSession(id); if (me) send("desk", me, text); });
	let current: Applied | undefined, last: ExtensionContext | undefined;
	// Report the policy actually applied, not a fresh read of a possibly changed configuration.
	let unresolved: string | undefined;
	pi.events?.on("phi:role-tools:query", query => {
		if (!query || typeof query !== "object") return;
		if (unresolved) Object.assign(query, { role: unresolved });
		else if (current) Object.assign(query, { role: current.name, tools: current.role.tools ? current.allTools?.filter(t => current!.role.tools!.includes(t)) : null });
	});
	const bridge = hostBridge<AgentsHost>("agents");
	bridge.bind(pi);
	// `run.host` is the test seam; under Phi the host answers on the bus (asked at each use: it may load after this plugin).
	const host = (): Partial<AgentsHost> => run?.host ?? bridge.get();
	const hub: Hub = run?.hub ?? ((path, body) => host().hub?.(path, body) ?? Promise.reject(new Error(NO_WORKFLOWS)));
	const desk = (): AgentsHost["desk"] | undefined => host().desk;
	// Workflows (run.ts): `finish` in a subagent, `/run` and the inactive `run` tool; first, so a role's allowlist sees them.
	registerRun(pi, hub, run?.on ?? (() => host().workflowsOn?.() ?? NO_WORKFLOWS));

	// Apply role choices on entry, not on resume or reload; preserve manual session picks.
	const keep = (ctx: ExtensionContext) => ctx.model?.id ?? "the session's";
	const setPick = async (name: string, key: string, ctx: ExtensionContext, quiet: boolean) => {
		const reg = ctx.modelRegistry as { getAvailable?: () => { provider: string; id: string }[]; getAll: () => { provider: string; id: string }[] };
		const eligibility: RoleEligibility = {};
		pi.events.emit(ROLE_ELIGIBILITY, eligibility);
		const pick = pickForRole(key, (await pluginEligibility(reg, ctx.scopedModels)).models, eligibility.available);
		const model = pick && ctx.modelRegistry.find(pick.provider, pick.id);
		if (!model) return void (quiet || ctx.ui.notify(`agent ${name}: no signed-in model in models.yaml ${key}; keeping ${keep(ctx)}`, "warning"));
		if (!(await pi.setModel(model))) return ctx.ui.notify(`agent ${name}: no auth for ${pick.provider}/${pick.id}; keeping ${keep(ctx)}`, "warning");
		const thinking = pick.thinking;
		if (thinking && !thinkingPinned()) pi.setThinkingLevel(thinking);
	};
	const thinkingPinned = () => process.argv.some(arg => arg === "--thinking" || arg.startsWith("--thinking="));
	const takeModel = async (name: string, ctx: ExtensionContext, quiet = false) => {
		if (!roleModelsEnabled() || pinned) return;
		const { table, error } = readRoleModels(), key = name === "pi" ? "plain" : name;
		if (error) return ctx.ui.notify(`agent: ${error}`, "error");
		if (Object.hasOwn(table, key)) return setPick(name, key, ctx, quiet);
		// The portable path uses only models.yaml; retain the current selection when absent.
	};

	const apply = async (name: string, ctx: ExtensionContext, newRole = true, envRole?: string): Promise<string | undefined> => {
		if (name === DESK || name === META) {
			const refusal = host().homeRefusal?.(envRole);
			if (refusal) return refusal;
		}
		// A broken external agents.config.ts is shown, not hidden; plain pi needs no config, so it is always the way out.
		let roles: Agents;
		try { roles = await load(); } catch (e) { if (name !== "pi") return message(e); ctx.ui.notify(`agent: ${message(e)}`, "error"); roles = { pi: {} }; }
		const role = Object.hasOwn(roles, name) ? roles[name] : undefined;
		if (!role) return `no role "${name}" (roles: ${Object.keys(roles).join(", ")})`;
		const allTools = current?.allTools ?? pi.getActiveTools();
		pi.setActiveTools(role.tools ? allTools.filter(t => role.tools!.includes(t)) : allTools);
		if (newRole) await takeModel(name, ctx);
		current = { name, role, prompt: promptText(role), allTools };
		unresolved = undefined;
		return undefined;
	};

	// The desk (desk.ts): one session above the metas. Taking it links the metas under it; a new meta goes under it.
	const myId = (ctx: ExtensionContext) => ctx.sessionManager.getSessionId?.() ?? "";
	const placed = (name: string, was: string | undefined, ctx: ExtensionContext) => {
		const id = myId(ctx), warn = (e: unknown) => ctx.ui.notify(`agent ${name}: board not updated (${(e as Error)?.message ?? e})`, "warning");
		if (!id) return;
		const d = desk();
		if (!d) { if (name === DESK || name === META) ctx.ui.notify(`agent ${name}: ${NO_DESK}; the role itself applies`, "warning"); return; }
		if (was === DESK && name !== DESK) d.leave(id);
		if (name === DESK) { d.claim(id); void d.linkMetas(hub, id).catch(warn); }
		if (name === META) void d.linkUnderDesk(hub, id).catch(warn);
	};


	const stillDesk = async (ctx: ExtensionContext) => {
		const me = myId(ctx), d = desk();
		if (current?.name !== DESK || !me || !d) return;
		const now = d.now();
		if (now === me) return void d.linkMetas(hub, me).catch(() => {}); // the next tick tries again
		const live = now ? await d.isLive(hub, now).catch(() => undefined) : false;
		if (live === undefined) return;
		if (!live) {
			if (now && Date.now() - (d.claimedAt() ?? 0) < grace) return;
			d.claim(me);
			void d.linkMetas(hub, me).catch(() => {});
			return ctx.ui.notify(`agent: the desk was ${now ? `claimed by ${now}, which is gone` : "empty"}; this session is the desk again`, "info");
		}
		await apply("pi", ctx);
		pi.appendEntry(ENTRY, { role: "pi" });
		const msg = `agent: session ${now} is the desk now; this one (${me}) is plain pi. /agent desk takes it back.`;
		ctx.ui.notify(msg, "warning");
		try { tell(me, msg); } catch {}
	};
	interval("agents-desk", () => { if (last) void stillDesk(last).catch(() => {}); }, deskTickMs, pi);

	const savedRoleOf = (ctx: ExtensionContext) => (ctx.sessionManager.getEntries().filter(e => e.type === "custom" && e.customType === ENTRY).at(-1) as { data?: { role?: string } } | undefined)?.data?.role;


	const newPlain = async (ctx: ExtensionContext) => {
		if (process.env.PI_SUBAGENT_CHILD === "1") return; // pi-subagents' SUBAGENT_CHILD_ENV (not exported by the package)
		if (!roleModelsEnabled() || pinned) return;
		if (!ctx.sessionManager.getEntries().some(e => e.type === "message")) await takeModel("pi", ctx, true).catch(error => ctx.ui.notify(`agent: ${message(error)}`, "error"));
	};

	// PHI_AGENT is read once and removed, so a pi started from this session's bash is plain pi unless told otherwise;
	// the role is kept as a session entry, so /reload and resume keep it.
	let pinned = false;
	pi.on("session_start", async (_e, ctx) => {
		bridge.bind(pi);
		pinned = launchModelPinned();
		const env = process.env.PHI_AGENT?.trim();
		delete process.env.PHI_AGENT;
		const savedRole = savedRoleOf(ctx);
		last = ctx;
		const name = env || savedRole;
		if (!name) return newPlain(ctx);
		if (name === current?.name) return;
		unresolved = name;
		const fresh = !!env && env !== savedRole;
		const err = await apply(name, ctx, fresh && !pinned, env).catch(message);
		if (err) return ctx.ui.notify(`PHI_AGENT: ${err}`, "error");
		if (fresh) { pi.appendEntry(ENTRY, { role: name }); placed(name, savedRole, ctx); }
		else await stillDesk(ctx); // resumed or reloaded: a desk taken meanwhile by another session is not taken back
	});

	pi.on("before_agent_start", (event) => {
		const p = current?.prompt?.replace(/\{\{session\}\}/g, () => pi.getSessionName?.() || "unnamed");
		if (!p) return;
		const o = event.systemPromptOptions;
		if ((current!.role.promptMode ?? "replace") === "append") o.appendSystemPrompt = [o.appendSystemPrompt, p].filter(Boolean).join("\n\n");
		else o.customPrompt = p;
	});

	const take = async (args: string, ctx: ExtensionContext) => {
		const name = args.trim();
		if (!name) {
			try { ctx.ui.notify(`agent: ${current?.name ?? "pi"}. Roles: ${Object.keys(await load()).join(", ")}`, "info"); }
			catch (e) { ctx.ui.notify(`agent: ${message(e)}`, "error"); }
			return;
		}
		const was = current?.name, err = await apply(name, ctx).catch(message);
		if (err) return ctx.ui.notify(`agent: ${err}`, "error");
		pi.appendEntry(ENTRY, { role: name });
		placed(name, was, ctx);
		ctx.ui.notify(`agent: now ${name}`, "info");
	};
	pi.registerCommand("agent", {
		description: "Take a role from the Pi agent directory's agents.config.ts. /agent lists roles; /agent <role> and /session <role> switch; /agent pi returns to plain Pi.",
		getArgumentCompletions: async (prefix: string) => Object.keys(await load().catch(() => ({}))).filter(n => n.startsWith(prefix)).map(n => ({ value: n, label: n })),
		handler: take,
	});
	// `/session` is pi's own command (exact text only), so `/session <role>` comes here as input, not as a command.
	pi.on("input", async (event, ctx) => {
		await stillDesk(ctx);
		const m = /^\/session\s+(\S+)\s*$/.exec(event.text ?? "");
		if (!m) return { action: "continue" as const };
		await take(m[1]!, ctx);
		return { action: "handled" as const };
	});
}
