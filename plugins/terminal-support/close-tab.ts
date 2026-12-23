

import { spawn } from "node:child_process";

/** After a clean quit: close this pane a moment later, detached, so Pi finishes writing first. */
export function closeOwnPaneLater(paneId = process.env.OTTY_PANE_ID, cli = "otty", run = (cmd: string, args: string[]) => { spawn(cmd, args, { detached: true, stdio: "ignore" }).unref(); }, env: NodeJS.ProcessEnv = process.env) {
	if (env.PHI_OTTY_CLOSE_ON_QUIT !== "1" || !paneId || !/^p_[\w]+$/.test(paneId)) return false;
	run("/bin/sh", ["-c", 'sleep 1; "$1" pane close "$2" --force -y >/dev/null 2>&1', "pane-close", cli, paneId]);
	return true;
}


const PI_TAIL = /To resume this session: pi\b|To report this crash: run `pi -r`|\(phi-auto\)|^↑[\d.]+[kM]? ↓[\d.]+[kM]? .*\$[\d.]+ /m;
/** A pane a Pi left behind: no agent runs in it and its last lines are Pi's (the shell prompt follows). */
export function deadPiPane(p: { agent?: string }, capture: string): boolean {
	if (p.agent) return false;
	const tail = capture.split("\n").filter(l => l.trim()).slice(-6).join("\n");
	return PI_TAIL.test(tail);
}
