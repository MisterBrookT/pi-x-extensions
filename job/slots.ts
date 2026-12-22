// At most `n` heavy commands at once across the whole machine, jobs and plain bash alike. A slot is a lock file
// `heavy-<i>` (created with O_EXCL) holding the owner's pid, session and command; a slot whose pid is dead is stale and
// freed. A heavy command that finds every slot busy waits and says who holds them; light commands never touch the slots.
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

/** A lock file with no readable content younger than this is still being written, not stale. */
const WRITE_GRACE_MS = 2000;
const WAIT_TICK_MS = 2000;
const LABEL_MAX = 30;
const COMMAND_MAX = 200;

/** Installs, test suites and browser runs. Cheap: one regex. */
const AT = String.raw`(?:^|[;&|(]\s*)(?:\w+=\S*\s+)*(?:nice\s+(?:-n\s*\d+\s+)?|time\s+|npx\s+(?:-y\s+)?|uvx?\s+run\s+(?:-\S+\s+)*|python3?\s+-m\s+)*`;
const HEAVY = new RegExp(AT + String.raw`(?:npm\s+(?:ci|install|i|test|t|run\s+(?:test|check)[\w:-]*)\b|pnpm\s+(?:i|install|test)\b|yarn(?:\s+install)?\s*(?:$|[;&|])|node\s+(?:[^|;&]*\s)?--test\b|node\s+\S*scripts\/test[\w-]*\.mjs|pytest|vitest|playwright|jest)`);
export const isHeavy = (cmd: string) => HEAVY.test(cmd);
/** The short name a holder shows: the heavy part of its command. */
const heavyLabel = (cmd: string) => (HEAVY.exec(cmd)?.[0] ?? cmd).replace(/^[;&|(\s]+/, "").replace(/^(?:\w+=\S*\s+|nice\s+(?:-n\s*\d+\s+)?|npx\s+(?:-y\s+)?)*/, "").replace(/\s+/g, " ").replace(/^node\s+.*--test$/, "node --test").slice(0, LABEL_MAX);

export type Holder = { pid: number; session: string; cmd: string; at: number };
export type Slot = { release(): void; waitedMs: number; holders: Holder[] };
export const defaultSlotDir = () => join(getAgentDir(), "job-slots");
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } };

/** A slot file's holder; undefined when the file is gone or not yet valid JSON (a writer is mid-write). */
function read(path: string): Holder | undefined {
	let text: string;
	try { text = readFileSync(path, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw e; }
	try { return JSON.parse(text); } catch { return undefined; }
}

/** Try each slot once; frees stale ones. Returns the taken path or the live holders. */
export function tryTake(me: Holder, n: number, dir = defaultSlotDir()): { path?: string; holders: Holder[] } {
	mkdirSync(dir, { recursive: true });
	const holders: Holder[] = [];
	for (let i = 0; i < n; i++) {
		const path = join(dir, `heavy-${i}`);
		for (let tries = 0; tries < 2; tries++) {
			try { const fd = openSync(path, "wx"); writeSync(fd, JSON.stringify(me)); closeSync(fd); return { path, holders }; }
			catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
			const h = read(path);
			if (h && alive(h.pid)) { holders.push(h); break; }
			if (!h) { // being written right now, or garbage: give a writer a moment before calling it stale
				try { if (Date.now() - statSync(path).mtimeMs < WRITE_GRACE_MS) break; } catch { continue; }
			}
			rmSync(path, { force: true }); // stale: its pid is gone
		}
	}
	return { holders };
}
export const holdersText = (hs: Holder[]) => `${hs.length} busy (${hs.map(h => `${h.session || `pid ${h.pid}`}: ${heavyLabel(h.cmd)}`).join(", ")})`;

export interface TakeSlotOptions { cmd: string; session: string; n: number; timeoutMs?: number; signal?: AbortSignal; onWait?: (text: string) => void; tickMs?: number; dir?: string; now?: () => number }

/** Wait for a slot. `onWait` is called once with the holders when it has to wait. Resolves `{ timedOut }` on timeout or abort. */
export async function takeSlot(o: TakeSlotOptions): Promise<Slot | { timedOut: true; holders: Holder[] }> {
	const now = o.now ?? Date.now, t0 = now(), me: Holder = { pid: process.pid, session: o.session, cmd: o.cmd.slice(0, COMMAND_MAX), at: t0 };
	let told = false, holders: Holder[] = [];
	for (;;) {
		const r = tryTake(me, o.n, o.dir);
		if (r.path) { const path = r.path; let done = false; return { waitedMs: now() - t0, holders, release: () => { if (done) return; done = true; const h = read(path); if (h?.at === me.at && h.pid === me.pid) rmSync(path, { force: true }); } }; }
		holders = r.holders;
		if (!told) { told = true; o.onWait?.(`waiting for a heavy slot: ${holdersText(holders)}`); }
		if (o.signal?.aborted || (o.timeoutMs !== undefined && now() - t0 >= o.timeoutMs)) return { timedOut: true, holders };
		await new Promise<void>(resolve => { const tm = setTimeout(resolve, o.tickMs ?? WAIT_TICK_MS); o.signal?.addEventListener("abort", () => { clearTimeout(tm); resolve(); }, { once: true }); });
	}
}
