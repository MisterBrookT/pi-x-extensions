import { quietly } from "../shared/host-services.ts";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";

export const MSG = "phi-resume";
const RESUME_MS = 30 * 60_000;
export const RESUME_TEXT = "You were reloaded mid-turn. Continue your last task from where it stopped: check what already finished (files, jobs, chat), then carry on. If it was already done, say so in one line.";
const resumeDir = () => process.env.PHI_RESUME_DIR ?? join(getAgentDir(), "phi-resume");
const markerPath = (id: string) => join(resumeDir(), `${createHash("sha256").update(id).digest("hex")}.json`);

const enabled = () => process.env.PHI_RESUME_ENABLE === "1";
const sessionId = (ctx: ExtensionContext) => ctx.sessionManager.getSessionId();

function takeMarker(id: string, now: number): number | undefined {
  const path = markerPath(id), claim = `${path}.${randomUUID()}.claim`;
  try { renameSync(path, claim); } catch { return undefined; }
  try {
    const m = JSON.parse(readFileSync(claim, "utf8"));
    return m?.id === id && m.reason === "reload" && Number.isSafeInteger(m.at) && m.at >= 0 && m.at <= now && now - m.at <= RESUME_MS ? m.at + RESUME_MS : undefined;
  } catch { return undefined; }
  finally { try { rmSync(claim, { force: true }); } catch { /* claimed markers cannot be replayed */ } }
}

export default function resume(pi: ExtensionAPI, opts: { now?: () => number } = {}) {
  const now = opts.now ?? Date.now;
  let busy: string | undefined, pending: ReturnType<typeof setTimeout> | undefined;
  let pendingId: string | undefined;
  const cancel = () => { clearTimeout(pending); pending = undefined; pendingId = undefined; };
  pi.on("agent_start", (_e, ctx) => { cancel(); busy = sessionId(ctx); });
  pi.on("agent_end", () => { busy = undefined; });
  pi.on("session_shutdown", (e, ctx) => {
    cancel();
    const id = sessionId(ctx), matches = busy === id;
    busy = undefined;
    if (!id) return;
    const path = markerPath(id);
    if (!enabled() || !matches || e.reason !== "reload") {
      try { rmSync(path, { force: true }); } catch { /* best effort */ }
      return;
    }
    try {
      mkdirSync(resumeDir(), { recursive: true, mode: 0o700 });
      writeFileSync(path, JSON.stringify({ id, at: now(), reason: "reload" }), { flag: "wx", mode: 0o600 });
    } catch { /* never replace an outstanding marker */ }
  });
  pi.on("session_start", (e, ctx) => {
    busy = undefined;
    const id = sessionId(ctx);
    if (!id || !enabled() || e.reason !== "reload") {
      cancel();
      if (id) try { rmSync(markerPath(id), { force: true }); } catch { /* best effort */ }
      return;
    }
    if (pendingId && pendingId !== id) cancel();
    const expiry = takeMarker(id, now());
    if (expiry === undefined) return;
    cancel();
    pendingId = id;
    pending = setTimeout(quietly(() => {
      pending = undefined; pendingId = undefined;
      if (!enabled() || sessionId(ctx) !== id || now() > expiry) return;
      pi.sendMessage({ customType: MSG, display: true, content: RESUME_TEXT, details: { text: RESUME_TEXT } }, { triggerTurn: true, deliverAs: "followUp" });
    }, pi), 0);
  });
}
