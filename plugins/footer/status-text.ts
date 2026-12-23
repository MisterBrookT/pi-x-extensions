

import { hostBridge } from "../shared/host-services.ts";
import { CHECK_STATUS } from "../shared/check-clock.ts";

type PlaceItem = "talk" | "waits" | "health" | "jobs";
type Slot = "aboveInput" | "footer";
/** What the Phi app lends the status wording (footer/host.ts): talk mode and the knob that moves items between the two slots. */
export interface StatusHost { talkText(): string; talkQueueText(): string; place(): Record<PlaceItem, Slot> }
/** Plain Pi: waits and jobs above the input, health in the footer (talk mode is the Phi app's). */
const DEFAULT_PLACE: Record<PlaceItem, Slot> = { talk: "footer", waits: "aboveInput", health: "footer", jobs: "aboveInput" };
const bridge = hostBridge<StatusHost>("footer");
/** Ask the host again whenever the session (re)starts: it may load after this plugin. */
export const bindStatusHost = (pi: Parameters<typeof bridge.bind>[0]) => bridge.bind(pi);
// The session plugin's wait words ("Waiting on tools and research"; plugins/session SESSION_STATUS). A literal, not an
// import: footer loads without the session plugin.
const SESSION_STATUS = "phi-sessions";


const noTime = (t: string | undefined, one: boolean) => one ? t?.replace(/,?\s*(?:next check|check|look) \d\d:\d\d/g, "").trim() : t;
const workText = (statuses: ReadonlyMap<string, string>) => noTime(statuses.get("phi-background"), statuses.has(CHECK_STATUS))?.replace(/\s*·\s*/g, ", ").replace(/(\d+) job(s?)\b/, "$1 background job$2").replace(/\blook (\d)/, "next check $1").trim() || "";

/** The items the placement table puts in one slot, in a fixed order (talk, waits, jobs, health), joined with commas. @public */
export function placed(statuses: ReadonlyMap<string, string>, slot: "aboveInput" | "footer"): string | undefined {
	const host = bridge.get(), P = host.place?.() ?? DEFAULT_PLACE, talkText = () => host.talkText?.() ?? "", talkQueueText = () => host.talkQueueText?.() ?? "", text: Record<string, string> = { talk: talkText() || "", waits: statuses.get(SESSION_STATUS) || "", jobs: workText(statuses), health: statuses.get("phi-health") || "" };
	const parts = (["talk", "waits", "jobs", "health"] as const).filter(k => P[k] === slot).map(k => text[k]).filter(Boolean);

	if (P.jobs === slot && statuses.get(CHECK_STATUS)) parts.push(statuses.get(CHECK_STATUS)!);


	if (slot === "aboveInput" && talkQueueText()) parts.push(talkQueueText());
	return parts.length ? parts.join(", ") : undefined;
}

/** The status row's text: session waits, jobs, the check time; middle dots become commas. Undefined when nothing temporary runs. */
export function statusRowText(statuses: ReadonlyMap<string, string>): string | undefined {
	return placed(statuses, "aboveInput");
}

/** Footer line 2 notices: the footer slot (talk, health). Talk's "queue N" stays above the input. */
export function footerNotices(statuses: ReadonlyMap<string, string>): string | undefined {
	const parts = [placed(statuses, "footer")].filter(Boolean);
	return parts.length ? parts.join(", ") : undefined;
}
