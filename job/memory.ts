// Memory and process-count guard for one job. The job's shell writes its pid ($$) to a file through Pi's bash
// commandPrefix, so the guard never wraps or replaces the command itself. Each tick sums the resident memory and the
// process count of the shell and all its descendants: above the warn cap it warns once, above 80% of the process cap it
// warns once, and above either kill cap it kills the job and says why.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JOB_DEFAULTS, type JobLimits } from "./defaults.ts";

/** Resident memory (KB) and process count of a pid and all its descendants. */
export type TreeUse = { kb: number; procs: number };
/** Reads one process tree; undefined when it cannot be read (the pid is gone or `ps` failed). */
export type TreeRead = (pid: number) => Promise<TreeUse | undefined>;

const KB_PER_GB = 2 ** 20;
const PS_TIMEOUT_MS = 5000;
/** Share of the process cap at which the session is warned. */
const PROC_WARN_SHARE = 0.8;

/** Sum a `ps -A -o pid=,ppid=,rss=` listing over `pid`'s tree. */
export function treeUse(text: string, pid: number): TreeUse | undefined {
	const kids = new Map<number, number[]>(), rss = new Map<number, number>();
	for (const line of text.split("\n")) {
		const [p, parent, r] = line.trim().split(/\s+/).map(Number);
		if (!p) continue;
		rss.set(p, r ?? 0);
		kids.set(parent!, [...kids.get(parent!) ?? [], p]);
	}
	if (!rss.has(pid)) return undefined;
	let kb = 0, procs = 0;
	for (const todo = [pid]; todo.length;) { const p = todo.pop()!; kb += rss.get(p) ?? 0; procs++; todo.push(...kids.get(p) ?? []); }
	return { kb, procs };
}

export const psTree: TreeRead = (pid) => new Promise(done => {
	execFile("ps", ["-A", "-o", "pid=,ppid=,rss="], { timeout: PS_TIMEOUT_MS }, (error, out) => done(error ? undefined : treeUse(String(out), pid)));
});

const gb = (kb: number) => `${(kb / KB_PER_GB).toFixed(1)} GB`;

export interface MemoryWatch {
	/** The Pi bash commandPrefix that records the job shell's pid. */
	prefix: string;
	stop(): void;
}

export interface MemoryWatchOptions {
	warn: (text: string) => void;
	kill: (reason: string) => void;
	read?: TreeRead;
	limits?: () => JobLimits;
	tickMs?: number;
}

/** Watch one job: `warn(text)` once per cap, `kill(reason)` once above a kill cap. Throws when the pid dir cannot be made. */
export function watchMemory(id: string, o: MemoryWatchOptions): MemoryWatch {
	// Own dir: the system temp dir can hold too many files to list.
	const dir = join(tmpdir(), "pi-jobs");
	mkdirSync(dir, { recursive: true });
	const file = join(dir, `job-${process.pid}-${id}-${Date.now()}.pid`);
	const k = { ...JOB_DEFAULTS, ...o.limits?.() }, read = o.read ?? psTree;
	let warned = false, warnedProcs = false, warnedRead = false, busy = false, over = false;
	const tick = async () => {
		if (busy || over) return;
		busy = true;
		try {
			const pid = Number(readFileSync(file, "utf8"));
			const use = pid ? await read(pid) : undefined;
			if (use === undefined || over) return;
			const { kb, procs } = use;
			if (procs > k.maxProcs) {
				over = true; clearInterval(timer);
				o.kill(`killed: ${procs} processes over the ${k.maxProcs} cap (maxProcs)`);
			} else if (kb > k.killGB * KB_PER_GB) {
				over = true; clearInterval(timer);
				o.kill(`killed: its processes used ${gb(kb)} of memory, above the ${k.killGB} GB cap (killGB)`);
			} else if (!warned && kb > k.warnGB * KB_PER_GB) {
				warned = true;
				o.warn(`Job ${id} uses ${gb(kb)} of memory, above ${k.warnGB} GB (warnGB). It is killed at ${k.killGB} GB. Stop it or let it run.`);
			}
			if (!over && !warnedProcs && procs > k.maxProcs * PROC_WARN_SHARE) {
				warnedProcs = true;
				o.warn(`Job ${id} runs ${procs} processes, over 80% of the ${k.maxProcs} cap (maxProcs). It is killed above ${k.maxProcs}.`);
			}
		} catch (error) {
			// The pid file does not exist until the shell starts; anything else is reported once.
			if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !warnedRead) { warnedRead = true; o.warn(`Memory guard of job ${id} cannot read ${file}: ${String(error)}`); }
		} finally { busy = false; }
	};
	const timer = setInterval(() => { void tick(); }, o.tickMs ?? k.everySeconds * 1000);
	timer.unref?.();
	return { prefix: `printf '%s' $$ > '${file}'`, stop: () => { clearInterval(timer); rmSync(file, { force: true }); } };
}
