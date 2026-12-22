// Text helpers for jobs: a short label, the last N/M progress, the footer line and the exit code.

export type JobState = "running" | "completed" | "failed" | "stopped";

const PROGRESS_WINDOW_CHARS = 2048;
const LABEL_MAX = 24;

/** The exit code a job shows: 0 when completed, the shell's code when failed, none while running or after a stop. */
export function exitCode(job: { state: JobState; output: string }): number | undefined {
	switch (job.state) {
		case "completed": return 0;
		case "failed": return Number(/exited with code (\d+)/.exec(job.output)?.[1] ?? 1);
		case "running": case "stopped": return undefined;
	}
}

/** Footer text: what is running, with the latest progress. */
export function statusText(running: number, progress?: string): string | undefined {
	if (!running) return undefined;
	const count = `${running} job${running === 1 ? "" : "s"}`;
	if (!progress) return `${count} running`;
	return running === 1 ? progress : `${count} running, ${progress}`;
}

/** The last N/M a job printed (a progress bar or a plain "N/M" line), from its recent output only. */
export function jobProgress(output: string): string | undefined {
	let last: string | undefined;
	for (const m of output.slice(-PROGRESS_WINDOW_CHARS).matchAll(/(?<![\d/.])(\d+)\/(\d+)(?![\d/])/g)) {
		const n = Number(m[1]), total = Number(m[2]);
		if (total > 1 && n <= total) last = `${n}/${total}`;
	}
	return last;
}

/** Words that name a runner, not the work. */
const RUNNERS = new Set(["python", "python3", "node", "bash", "sh", "zsh", "uv", "npm", "npx", "pnpm", "yarn", "run", "exec", "timeout", "env", "nohup", "time", "caffeinate", "-m"]);

/** A short name for a job: its script or npm script, not the interpreter, env or cd. */
export function jobLabel(command: string): string {
	// Quoted text (awk or grep programs) is not a command.
	const plain = command.replace(/'[^']*'|"[^"]*"/g, " ");
	const useful = (w: string) => /^[\w./~-]*[A-Za-z][\w./~-]*$/.test(w) && !/^[A-Z_][A-Z0-9_]*=/.test(w) && !w.startsWith("-") && !RUNNERS.has(w);
	const parts = plain.split(/&&|;|\|\||\|/).map(x => x.trim()).filter(Boolean);
	// The work is the first part that is not cd or setup.
	const main = parts.find(x => !/^(cd|git checkout|export|source|set)\b/.test(x)) ?? parts.at(-1) ?? command;
	const word = main.split(/\s+/).find(useful) ?? "job";
	return (word.split("/").at(-1) ?? word).replace(/\.[a-z0-9]+$/i, "").slice(0, LABEL_MAX) || "job";
}
