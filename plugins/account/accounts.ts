


import crypto from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { quietly } from "../shared/host-services.ts";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { claudeUsageWindows, isStale, windows } from "@brooktang/kaji-quota";

export interface Account { id: string; label: string; email?: string; provider?: AccountEntry["provider"]; configDir?: string; dir?: string; disabled?: boolean }
export interface Usage { left?: number; resetsAt?: string; fiveHourLeft?: number; fiveHourResetsAt?: string; sevenDayLeft?: number; sevenDayResetsAt?: string; checkedAt?: number }

import { kvGet, kvSet, kvUpdate, readAccounts, type AccountEntry } from "./store.ts";
import { agyPlan, agyUsage } from "./agy.ts";
export type { AccountEntry };
import { loginOf } from "../phi-codex/codex-auth.ts";
const read = <T>(k: string, d: T): T => kvGet<T>(k, d);
const update = <T>(k: string, fn: (all: T) => T): T => kvUpdate<T>(k, {} as T, fn);


export const inventory = (): Account[] => readAccounts();


interface ClaudeFields { email?: string; oauth: boolean }
type Json = { oauthAccount?: { emailAddress?: unknown }; tokens?: { id_token?: unknown } } | null;
type IdClaims = { email?: unknown; "https://api.openai.com/auth"?: { chatgpt_plan_type?: unknown } } | undefined;
interface CodexFields { email?: string; plan?: string; accountId?: string }
const fileCache = new Map<string, { key: string; v: unknown }>();
function cachedFields<T>(path: string, pick: (j: Json) => T): T | undefined {
	let key: string;
	try { const st = statSync(path); key = `${st.mtimeMs}:${st.size}:${st.ino}`; } catch { fileCache.delete(path); return undefined; }
	const hit = fileCache.get(path);
	if (hit?.key === key) return hit.v as T | undefined;
	let v: T | undefined;
	try { v = pick(JSON.parse(readFileSync(path, "utf8")) as Json); } catch { v = undefined; }
	fileCache.set(path, { key, v });
	return v;
}
const claudeFields = (configDir: string | undefined): ClaudeFields | undefined =>
	cachedFields(join(configDir ?? homedir(), ".claude.json"), (j): ClaudeFields => {
		const email = j?.oauthAccount?.emailAddress;
		return { oauth: !!j?.oauthAccount, ...(typeof email === "string" ? { email } : {}) };
	});
const codexFields = (dir: string | undefined): CodexFields | undefined =>
	cachedFields(join(dir ?? join(homedir(), ".codex"), "auth.json"), (j): CodexFields => {
		const tokens = j?.tokens, token = tokens?.id_token;
		let claims: IdClaims;
		try { claims = typeof token === "string" ? JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as IdClaims : undefined; } catch { claims = undefined; }
		const t = claims?.["https://api.openai.com/auth"]?.chatgpt_plan_type;
		let accountId: string | undefined;
		try { accountId = loginOf(tokens as Parameters<typeof loginOf>[0]).accountId; } catch { accountId = undefined; }
		return { ...(typeof claims?.email === "string" ? { email: claims.email } : {}), ...(typeof t === "string" ? { plan: codexPlan(t) } : {}), ...(accountId ? { accountId } : {}) };
	});
/** The email a login is signed in as, read from the login itself (never stored): Claude's .claude.json oauthAccount,
 * Codex's id token in auth.json. Undefined when it cannot be read. */
export function loginEmail(a: Account): string | undefined {
	return a.provider === "codex" ? codexFields(a.dir)?.email : claudeFields(a.configDir)?.email;
}
const FIVE_H = 5 * 3600_000, SEVEN_D = 7 * 86400_000;


export function planOf(a: Account): string | undefined {
	try {
		if (a.provider === "codex") return codexFields(a.dir)?.plan;
		return loginState(a).plan;
	} catch { return undefined; }
}
/** chatgpt_plan_type in plain words (self_serve_business_prolite -> Business). */
export function codexPlan(t: string): string {
	const s = t.toLowerCase();
	for (const [re, name] of [[/business/, "Business"], [/enterprise/, "Enterprise"], [/edu/, "Edu"], [/team/, "Team"], [/pro/, "Pro"], [/plus/, "Plus"], [/free/, "Free"]] as const) if (re.test(s)) return name;
	return t;
}
/** Claude's tier first (max_5x / max_20x), else its subscription type. */
export function claudePlan(sub?: string, tier?: string): string | undefined {
	const m = /max_(\d+)x/i.exec(tier ?? "");
	if (m) return `Max ${m[1]}x`;
	if (!sub) return undefined;
	return ({ pro: "Pro", max: "Max", team: "Team", enterprise: "Enterprise", free: "Free" } as Record<string, string>)[sub.toLowerCase()] ?? sub;
}
/** How old a reading is, short: "40m", "6h", "12d". */
export const ageText = (ms: number) => ms >= 86400_000 ? `${Math.floor(ms / 86400_000)}d` : ms >= 3600_000 ? `${Math.floor(ms / 3600_000)}h` : `${Math.max(0, Math.floor(ms / 60_000))}m`;


export function currentUsage(u: Usage | undefined, now = Date.now()): { u: Usage; stale?: string } {
	if (!u?.checkedAt) return { u: u ?? {} };
	const age = now - u.checkedAt, fresh5 = age < FIVE_H;
	if (u.fiveHourLeft === undefined && u.sevenDayLeft === undefined) return fresh5 ? { u } : { u: { checkedAt: u.checkedAt }, stale: ageText(age) };
	const out: Usage = { checkedAt: u.checkedAt, ...windowIf(fresh5, u.fiveHourLeft, u.fiveHourResetsAt, "fiveHour"), ...windowIf(age < SEVEN_D, u.sevenDayLeft, u.sevenDayResetsAt, "sevenDay") };
	return withLeft(u, out, fresh5, ageText(age));
}
/** The tighter current window as `left`/`resetsAt`; stale when the 5h window is past or no window is current. */
function withLeft(u: Usage, out: Usage, fresh5: boolean, age: string): { u: Usage; stale?: string } {
	const best = tighter(out), has5 = u.fiveHourLeft !== undefined;
	if (!best) return { u: out, stale: age };
	out.left = u.left === 0 && (fresh5 || !has5) ? 0 : best[0];
	if (best[1]) out.resetsAt = best[1];
	return has5 && !fresh5 ? { u: out, stale: age } : { u: out };
}
function tighter(u: Usage): [number, string | undefined] | undefined {
	const ws = ([[u.fiveHourLeft, u.fiveHourResetsAt], [u.sevenDayLeft, u.sevenDayResetsAt]] as [number | undefined, string | undefined][]).filter(x => x[0] !== undefined) as [number, string | undefined][];
	return ws.length ? ws.reduce((x, y) => y[0] < x[0] ? y : x) : undefined;
}
function windowIf(keep: boolean, left: number | undefined, reset: string | undefined, k: "fiveHour" | "sevenDay"): Usage {
	return keep && left !== undefined ? { [`${k}Left`]: left, ...(reset ? { [`${k}ResetsAt`]: reset } : {}) } as Usage : {};
}
/** Which login family a routing call is about. Claude is the default everywhere, so existing callers are unchanged. */
export type Provider = "claude" | "codex";


export const sharedCodexDir = (a: { provider?: string; dir?: string }): boolean =>
	a.provider === "codex" && resolve(a.dir ?? join(homedir(), ".codex")) === resolve(homedir(), ".codex");
/** Where a Codex account signs in: its own dir, ~/.codex-<id> when its dir is the shared one. */
export const codexHome = (a: { id?: string; provider?: string; dir?: string }): string | undefined =>
	sharedCodexDir(a) ? join(homedir(), `.codex-${a.id ?? "phi"}`) : a.dir;
/** The ChatGPT account id a Codex dir holds, undefined when unreadable. */
function codexLoginId(a: Account): string | undefined {
	return a.dir ? codexFields(a.dir)?.accountId : undefined;
}
/** What is wrong with where a Codex account keeps its login: the shared ~/.codex, or the same login as another account. */
export function codexDirProblem(a: Account, list: Account[] = inventory()): string | undefined {
	if (a.provider !== "codex") return undefined;
	if (sharedCodexDir(a)) return `shared with the ChatGPT app; sign in again to ~/.codex-${a.id}`;
	const mine = codexLoginId(a);
	if (!mine) return undefined;
	const same = list.filter(x => x.provider === "codex" && !x.disabled && !sharedCodexDir(x) && codexLoginId(x) === mine).map(x => x.id);
	return same.length > 1 ? `${same.slice(0, -1).join(", ")} and ${same.at(-1)} hold the same login` : undefined;
}
/** Logins of one provider. Claude never sees a Codex entry and the reverse. */
export const accounts = (provider: Provider = "claude"): Account[] =>
	inventory().filter(a => provider === "claude" ? !a.provider || a.provider === "claude" : a.provider === provider);
/** kv session-accounts key: Claude keeps the bare session id (existing data), others are prefixed. */
const sessionKey = (p: Provider | "google", session: string) => p === "claude" ? session : `${p}:${session}`;



export function wrongLogin(a: Account): string | undefined {
	if (!a.email) return undefined;
	const got = loginEmail(a);
	return got?.toLowerCase() === a.email.toLowerCase() ? undefined : got ?? "";
}

export const usage = (): Record<string, Usage> => read("accounts-usage", {});
/** A usage reading. One process writes these: the always-running hub service (plugins/remote/hub/usage-poll.ts). */
export function recordUsage(id: string, u: Usage): void {
	const at = Date.now();
	update<Record<string, Usage & { coolUntil?: number }>>("accounts-usage", all => {
		for (const k of Object.keys(all)) if (k.startsWith("_active")) delete all[k]; // pointers of older code
		const { coolUntil: _old, ...prev } = all[id] ?? {};
		all[id] = { ...prev, ...u, checkedAt: at };
		return all;
	});
}
/** Drop the reading of an account that was removed. */
export function forgetUsage(id: string): void {
	update<Record<string, unknown>>("accounts-usage", all => { delete all[id]; for (const k of Object.keys(all)) if (k.startsWith("_active")) delete all[k]; return all; });
}


export function ready(a: Account): boolean {
	if (a.disabled) return false;
	if (a.provider === "codex") return !!a.dir && !sharedCodexDir(a) && existsSync(join(a.dir, "auth.json"));
	if (loginState(a).ended) return false;
	if (!a.configDir) return true;
	if (existsSync(join(a.configDir, ".credentials.json"))) return true;
	return !!claudeFields(a.configDir)?.oauth;
}

export function claudeKeychainService(configDir?: string): string {
	return configDir ? `Claude Code-credentials-${crypto.createHash("sha256").update(resolve(configDir)).digest("hex").slice(0, 8)}` : "Claude Code-credentials";
}
/** Anthropic logins have a fixed end (~30 days after `claude auth login`); refreshing never extends it. Ended: Claude
 * Code's loginEnded mark (or ours after invalid_grant), emptied tokens, or refreshTokenExpiresAt in the past. */
export function loginEnded(o: Record<string, any> | undefined, now = Date.now()): boolean {
	if (!o || typeof o !== "object") return true;
	if (o.loginEnded) return true;
	if (!o.accessToken && !o.refreshToken) return true;
	return typeof o.refreshTokenExpiresAt === "number" && o.refreshTokenExpiresAt > 0 && o.refreshTokenExpiresAt <= now;
}
/** Read-only: the stored Claude credential JSON (file, else keychain), or undefined when there is none. Never logged. */
function storedClaudeCredential(a: Account): string | undefined {
	const file = join(a.configDir ?? join(homedir(), ".claude"), ".credentials.json");
	if (existsSync(file)) return readFileSync(file, "utf8");
	if (process.platform !== "darwin") return undefined;
	try { return execFileSync("security", ["find-generic-password", "-s", claudeKeychainService(a.configDir), "-w"], { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }); }
	catch { return undefined; } // no item (or keychain hiccup): fall back to the profile files
}
export interface LoginState { ended: boolean; loginEndsAt?: number; plan?: string }
const loginCache = new Map<string, { at: number; state: LoginState }>();
/** Whether a Claude login has ended, and when it will (refreshTokenExpiresAt). Cached 30 s: routing asks per request. */
export function loginState(a: Account, now = Date.now()): LoginState {
	if (a.provider === "codex") return { ended: false };
	const key = a.configDir ? resolve(a.configDir) : "";
	const hit = loginCache.get(key);
	if (hit && now - hit.at < 30_000) return hit.state;
	let state: LoginState = { ended: false };
	const raw = storedClaudeCredential(a);
	if (raw !== undefined) {
		let o: any; try { o = raw.trim() ? JSON.parse(raw)?.claudeAiOauth ?? null : null; } catch { o = null; }
		// null: no OAuth login in it (blank, unparsable, other keys): no verdict here, the profile files decide.
		if (o !== null) state = credentialState(o, now);
	}
	loginCache.set(key, { at: now, state });
	return state;
}
function credentialState(o: { subscriptionType?: string; rateLimitTier?: string; refreshTokenExpiresAt?: number; loginEnded?: boolean; accessToken?: string; refreshToken?: string } | undefined, now: number): LoginState {
	const p = o ? claudePlan(o.subscriptionType, o.rateLimitTier) : undefined, end = o?.refreshTokenExpiresAt;
	return { ended: loginEnded(o, now), ...(typeof end === "number" && end > 0 ? { loginEndsAt: end } : {}), ...(p ? { plan: p } : {}) };
}
/** Forget cached login states (after a refresh wrote a new credential). */
export const forgetLoginStates = () => loginCache.clear();

/** Disabled/unready profiles and a recent OAuth organization denial are not usable logins. */
export function routable(a: Account, now = Date.now()): boolean {
	const health = outcomes()[a.id];
	if (health?.reason === "dead" && health.loginMtime === loginMtime(a)) return false;
	return ready(a) && wrongLogin(a) === undefined && !(health?.reason === "oauth_org_denied" && Number.isFinite(health.at) && now < health.at + 6 * 3600_000);
}



export interface SessionAccount { active?: string; at?: number }
export const sessionAccounts = (): Record<string, SessionAccount> => read("session-accounts", {});
export function recordAccountUsed(session: string, id: string, provider: Provider | "google" = "claude"): void {
	const k = sessionKey(provider, session);
	update<Record<string, SessionAccount & { pin?: string }>>("session-accounts", all => {
		const { pin: _legacy, ...prev } = all[k] ?? {};
		all[k] = { ...prev, active: id, at: Date.now() };
		// Keep the file small: newest 300 sessions.
		return Object.fromEntries(Object.entries(all).sort((x, y) => (y[1].at ?? 0) - (x[1].at ?? 0)).slice(0, 300));
	});
}
/** The account a session's last request actually ran on, if that account is still usable. */
export function lastAccountUsed(session: string, provider: Provider = "claude", now = Date.now()): string | undefined {
	const id = sessionAccounts()[sessionKey(provider, session)]?.active;
	return id && accounts(provider).some(a => a.id === id && routable(a, now)) ? id : undefined;
}

export interface AccountOutcome { status: number; reason: "ok" | "quota" | "oauth_org_denied" | "unauthorized" | "dead" | "other"; requestId?: string; at: number; loginMtime?: number }
/** mtime of a login file (Codex auth.json, Claude .credentials.json); 0 when missing. */
export function loginMtime(a: Account): number {
	try { return statSync(a.provider === "codex" ? join(a.dir ?? join(homedir(), ".codex"), "auth.json") : join(a.configDir ?? join(homedir(), ".claude"), ".credentials.json")).mtimeMs; } catch { return 0; }
}

export function markDead(a: Account): void {
	const mtime = loginMtime(a);
	update<Record<string, AccountOutcome>>("accounts-health", all => { all[a.id] = { status: 401, reason: "dead", at: Date.now(), loginMtime: mtime }; return all; });
}
/** Clears the dead mark after the account answered; true when it was dead (its alert can close). */
export function markAlive(id: string): boolean {
	let was = false;
	update<Record<string, AccountOutcome>>("accounts-health", all => {
		was = all[id]?.reason === "dead";
		if (was) all[id] = { status: 200, reason: "ok", at: Date.now() };
		return all;
	});
	return was;
}
/** Last response per account, metadata only. No response bodies or credential material. */
export const outcomes = (): Record<string, AccountOutcome> => read("accounts-health", {});
/** Note the last answer an account gave. Data only: routable() reads the organization denial from it. */
export function noteOutcome(id: string, status: number, reason: AccountOutcome["reason"], requestId?: string | null): void {
	const entry: AccountOutcome = { status, reason, at: Date.now(), ...(requestId && /^[A-Za-z0-9_-]{1,200}$/.test(requestId) ? { requestId } : {}) };
	update<Record<string, AccountOutcome>>("accounts-health", all => { all[id] = entry; return all; });
}
/** Kaji's windows (@brooktang/kaji-quota) as a usage reading: % left of each window and of the tighter one. */
function asUsage(w: ReturnType<typeof windows>): Usage {
	return { left: w.left, resetsAt: w.resetsAt, ...(w.fiveHourLeft !== undefined ? { fiveHourLeft: w.fiveHourLeft } : {}), ...(w.fiveHourResetsAt ? { fiveHourResetsAt: w.fiveHourResetsAt } : {}),
		...(w.weeklyLeft !== undefined ? { sevenDayLeft: w.weeklyLeft } : {}), ...(w.weeklyResetsAt ? { sevenDayResetsAt: w.weeklyResetsAt } : {}) };
}
/** % left from Anthropic's /api/oauth/usage: the tighter of the 5-hour and weekly windows (Kaji's rule). */
export const leftFromUsage = (d: unknown): Usage => asUsage(claudeUsageWindows(d));

/** % left from ChatGPT's backend-api/wham/usage (primary = 5-hour, secondary = weekly), by Kaji's rule; 0 once a limit is reached. */
export function leftFromCodexUsage(d: { rate_limit?: { limit_reached?: boolean; primary_window?: { used_percent?: number; reset_at?: number } | null; secondary_window?: { used_percent?: number; reset_at?: number } | null } | null }): Usage {
	const rl = d?.rate_limit, l: Record<string, unknown> = {};
	for (const [w, k] of [[rl?.primary_window, "five_hour"], [rl?.secondary_window, "seven_day"]] as const)
		if (w && typeof w.used_percent === "number") { l[`${k}_used_percent`] = w.used_percent; if (typeof w.reset_at === "number") l[`${k}_resets_at`] = w.reset_at; }
	const u = asUsage(windows(l));
	if (rl?.limit_reached) u.left = 0;
	return u;
}

/** Stored Claude Code OAuth token of a profile, read-only: <configDir>/.credentials.json, else the macOS keychain
 * item Claude Code uses. Never renews (no claude run); the value never leaves the caller. */
/** The stored Claude login's access-token end (epoch ms), 0 when none; read-only, never the token. */
export function storedClaudeExpiry(a: Account): number {
	try { const e = JSON.parse(storedClaudeCredential(a) ?? "")?.claudeAiOauth?.expiresAt; return typeof e === "number" ? e : 0; } catch { return 0; }
}
export async function storedClaudeToken(a: Account): Promise<{ value: string; expires: number }> {
	const raw = storedClaudeCredential(a);
	const o = raw ? JSON.parse(raw)?.claudeAiOauth : undefined;
	if (loginEnded(o) || typeof o?.accessToken !== "string" || typeof o?.expiresAt !== "number") throw new Error("no login");
	return { value: o.accessToken, expires: o.expiresAt };
}

export interface UsageResult { id: string; status: "updated" | "fresh" | "failed"; error?: string }
/**
 * Refresh % left for every Claude account that has credentials, not just the first planned one, so an exhausted
 * second account and a newly added one get real numbers. Accounts checked within minAgeMs are skipped; one
 * failure never stops the others. token(a) is the caller's credential adapter (default: stored token, no renewal).
 */
export async function refreshUsage(options: { token?: (a: Account) => Promise<string>; fetch?: typeof fetch; signal?: AbortSignal; minAgeMs?: number; url?: string; only?: string[] } = {}): Promise<UsageResult[]> {
	const minAge = options.minAgeMs ?? 4 * 60_000, get = options.fetch ?? fetch;
	const url = "https://api.anthropic.com/api/oauth/usage";
	const token = options.token ?? (async (a: Account) => { const t = await storedClaudeToken(a); if (t.expires <= Date.now()) throw new Error("login expired"); return t.value; });
	const out: UsageResult[] = [];
	// `only`: the sign-in check reads the accounts named, routable or not (a fresh login may still carry an old mark).
	for (const a of accounts("claude").filter(a => options.only ? options.only.includes(a.id) : routable(a))) {
		options.signal?.throwIfAborted();
		if (Date.now() - (usage()[a.id]?.checkedAt ?? 0) < minAge) { out.push({ id: a.id, status: "fresh" }); continue; }
		try {
			const r = await get(url, { headers: { Authorization: `Bearer ${await token(a)}`, "anthropic-beta": "oauth-2025-04-20" }, signal: options.signal });
			if (!r.ok) throw new Error(`HTTP ${r.status}`);
			const u = leftFromUsage(await r.json() as Record<string, unknown>);
			recordUsage(a.id, u);
			out.push({ id: a.id, status: "updated" });
		} catch (e) {
			if (options.signal?.aborted) throw e;
			out.push({ id: a.id, status: "failed", error: e instanceof Error ? e.message.slice(0, 80) : "failed" });
		}
	}
	return out;
}


// ---- Phone/footer rows (moved from account/hub.ts, step 3 of docs/architecture-map.md) ----
/** Safe shell word: plain when it can be, else single-quoted. */
export const shellWord = (s: string) => /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;

export function loginCommand(a: { id?: string; provider?: string; configDir?: string; dir?: string }): string {
	if (a.provider === "google") return `${shellWord(agyBinary() ?? AGY_HOMEBREW)} login`;
	if (a.provider === "codex") { const dir = codexHome(a); return `${dir ? `CODEX_HOME=${shellWord(dir)} ` : ""}codex login`; }
	return `${a.configDir ? `CLAUDE_CONFIG_DIR=${shellWord(a.configDir)} ` : ""}claude auth login`;
}
/** The tmux session a sign-in runs in, on the hub's server (tmux forbids "." and ":" in names). */
export const signinSession = (id: string) => `signin-${id.replace(/[.:]/g, "_")}`;


export const deviceLoginCommand = (a: { id?: string; provider?: string; configDir?: string; dir?: string }) =>
	a.provider === "codex" ? `${loginCommand(a)} --device-auth` : a.provider === "google" ? `${loginCommand(a)} --no-browser` : loginCommand(a);
/** What runs in that session: the login, then a pause so its last words stay readable. */


export const signinScript = (a: { id?: string; provider?: string; configDir?: string; dir?: string; email?: string }) =>
	`${deviceLoginCommand(a)}; rc=$?;${pinCheck(a)} echo; if [ $rc -eq 0 ]; then echo Done. This tab can close.; sleep 2; else echo "Sign-in failed (exit $rc). Done. This tab can close."; sleep 60; fi`;

function pinCheck(a: { id?: string; provider?: string; dir?: string; email?: string }): string {
	const dir = codexHome(a);
	if (a.provider !== "codex" || !a.email || !dir) return "";
	const js = `const [d,w]=process.argv.slice(1);let g;try{const t=JSON.parse(require("fs").readFileSync(d+"/auth.json","utf8")).tokens.id_token;g=JSON.parse(Buffer.from(t.split(".")[1],"base64url")).email}catch{}if(String(g).toLowerCase()!==w.toLowerCase()){console.log("signed in as "+(g||"an unreadable account")+", expected "+w);process.exit(3)}`;
	return ` if [ $rc -eq 0 ]; then ${shellWord(process.execPath)} -e ${shellQuote(js)} ${shellWord(dir)} ${shellWord(a.email)} || rc=3; fi;`;
}
const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;


export function signInCommand(a: { id: string }): string {
	const entry = a.id === "google-agy" ? { id: a.id, provider: "google" } : inventory().find(x => x.id === a.id);
	return loginCommand(entry ?? a);
}

const AGY_HOMEBREW = "/opt/homebrew/bin/agy";


export function agyBinary(): string | undefined {
	const env = process.env.PHI_AGY;
	if (env !== undefined) return env && existsSync(env) ? env : undefined;
	const onPath = (process.env.PATH ?? "").split(delimiter).filter(Boolean).map(d => join(d, "agy")).find(p => existsSync(p));
	return onPath ?? (existsSync(AGY_HOMEBREW) ? AGY_HOMEBREW : undefined);
}

function googleAccountRow(now: number): AccountRow {
	const ok = agySignedIn(), p = agyPlan(), cur = currentUsage(agyUsage(), now), x = cur.u;
	return { id: "google-agy", label: "Google (Antigravity)", provider: "google", state: ok ? "ok" : "signedOut", ...(p ? { plan: p } : {}),
		...(ok && x.left !== undefined ? { left: x.left } : {}), ...(ok && x.resetsAt ? { resetsAt: x.resetsAt } : {}), ...(ok && x.checkedAt ? { observedAt: x.checkedAt } : {}),
		...(ok && cur.stale && x.left === undefined ? { stale: true, staleAge: cur.stale } : {}), ...(ok ? {} : { signIn: signInCommand({ id: "google-agy" }) }) };
}


const AGY_LOGIN = "agy-login", AGY_LOGIN_FRESH_MS = 60_000;
type AgyLogin = { ok: boolean; checkedAt: number };
let agyAsking = false;
/** @public for tests and the sign-in check: store what `agy login --status` said. */
export const noteAgyLogin = (ok: boolean) => kvSet(AGY_LOGIN, { ok, checkedAt: Date.now() } satisfies AgyLogin);
export function agySignedIn(now = Date.now()): boolean {
	const bin = agyBinary();
	if (!bin) return false;
	const last = kvGet<AgyLogin | undefined>(AGY_LOGIN, undefined);
	if (!last) {
		let ok = true;
		try { execFileSync(bin, ["login", "--status"], { timeout: 3000, stdio: "ignore" }); } catch (e) { ok = false; if ((e as { signal?: unknown }).signal) return false; } // a timeout is not stored
		noteAgyLogin(ok);
		return ok;
	}
	if (now - last.checkedAt >= AGY_LOGIN_FRESH_MS && !agyAsking) {
		agyAsking = true;
		execFile(bin, ["login", "--status"], { timeout: 20_000 }, quietly((e: (Error & { code?: unknown; killed?: boolean }) | null) => {
			agyAsking = false;
			if (!e?.killed) noteAgyLogin(!e); // a timeout says nothing about the login
		}));
	}
	return last.ok;
}

export interface AccountRow { id: string; label: string; provider: "claude" | "codex" | "google"; signIn?: string; problem?: string; check?: { ok: boolean; at: number; reason?: string }; left?: number; resetsAt?: string; window?: "5h" | "week"; state: "ok" | "signedOut" | "unknown" | "stale"; plan?: string; stale?: boolean; staleAge?: string; resting?: boolean; observedAt?: number; lastResponse?: { status: number; reason: string; at: number }; retryAt?: number; retryEligible?: boolean }

/** The reading a row may show (only windows still current), and its plan and stale marks. */
function rowReading(a: Account, u: Usage | undefined, now: number): { x: Usage; allOld: boolean; extra: Pick<AccountRow, "plan" | "stale" | "staleAge"> } {
	const cur = currentUsage(u, now), allOld = !!cur.stale && cur.u.left === undefined, p = planOf(a);
	return { x: cur.u, allOld, extra: { ...(p ? { plan: p } : {}), ...(allOld ? { stale: true, staleAge: cur.stale } : {}) } };
}
export function rows(now = Date.now()): AccountRow[] {
	const u = usage();
	const health = outcomes();
	const rows: AccountRow[] = inventory().filter(a => !a.disabled).map(a => {
		const provider = a.provider === "codex" ? "codex" : "claude";
		const { x, extra } = rowReading(a, u[a.id], now);
		const left = x?.left, isReady = ready(a);
		const state = !isReady ? "signedOut" : left === undefined ? "unknown" : !x?.checkedAt || isStale(x.checkedAt, now) ? "stale" : "ok";
		const last = health[a.id], wrong = wrongLogin(a), login = provider === "claude" ? loginState(a, now) : { ended: false };
		const where = codexDirProblem(a), needs = state === "signedOut" || wrong !== undefined || !!where;

		const problem = login.ended ? `login ended${login.loginEndsAt ? ` ${new Date(login.loginEndsAt).toISOString().slice(0, 10)}` : ""}` : [wrong !== undefined ? `signed in as ${wrong || "an unreadable account"}, expected ${a.email}` : "", where ?? ""].filter(Boolean).join("; ") || undefined;
		return { id: a.id, label: a.label, provider, ...extra, ...(needs ? { signIn: signInCommand(a) } : {}), ...(problem ? { problem } : {}), ...(left !== undefined ? { left } : {}), ...(x?.resetsAt ? { resetsAt: x.resetsAt } : {}), state,
			...(x?.checkedAt ? { observedAt: x.checkedAt } : {}),
			...(last ? { lastResponse: { status: last.status, reason: last.reason, at: last.at } } : {}) };
	});
	if (agyBinary()) rows.push(googleAccountRow(now));
	return rows;
}
