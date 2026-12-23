

import type { ProgramStatus } from "@earendil-works/pi-tui";

/** What the tab status reads. Plain Pi knows `busy` and `question`; the Phi host adds its live screen (waits, workers, jobs). */
export interface LiveSession { busy?: boolean; question?: unknown; jobs?: number; [host: string]: unknown }
/** What a session is doing, as words for the tab. Pi alone: "Thinking..." while a turn runs. */
export type Activity = (s: LiveSession) => string;
const piActivity: Activity = s => !s.question && s.busy ? "Thinking..." : "";



function programStatusFor(s: LiveSession, activity: Activity): ProgramStatus {
	if (s.question) return { state: "blocked", kind: "question", app: "pi" };
	const line = activity(s), jobs = s.jobs ?? 0;
	if (line) return { state: "working", message: line, app: "pi" };
	return jobs > 0 ? { state: "working", message: jobs + (jobs > 1 ? " jobs running" : " job running"), app: "pi" } : { state: "idle", app: "pi" };
}

type Terminal = { setProgramStatus(status: ProgramStatus): void };
const OWN = Symbol.for("phi.programStatus");

/** Take over the terminal's program status: Pi's own calls are dropped, report() sends only on change. */
export function ownProgramStatus(terminal: Terminal): { report(s: LiveSession, activity?: Activity): void } {
	const t = terminal as Terminal & { [OWN]?: { report(s: LiveSession, activity?: Activity): void } };
	if (t[OWN]) return t[OWN];
	const send = terminal.setProgramStatus.bind(terminal);
	let last = "", error = "";
	const put = (st: ProgramStatus) => { const key = JSON.stringify(st); if (key === last) return; last = key; send(st); };

	terminal.setProgramStatus = (st: ProgramStatus) => {
		if (st?.state !== "error") return;
		error = String(st.message || "error").split("\n")[0].trim() || "error";
		put({ state: "error", message: error, app: "pi" });
	};
	const own = { report(s: LiveSession, activity: Activity = piActivity) {
		const st = programStatusFor(s, activity);
		if (st.state === "idle" && error) return;
		if (st.state !== "idle") error = "";
		put(st);
	} };
	t[OWN] = own;
	return own;
}
