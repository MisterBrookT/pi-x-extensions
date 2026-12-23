

import type { Item, Msg, Source } from "./proactive.ts";
import { isMe } from "./proactive.ts";
import { FORYOU_DEFAULTS } from "./defaults.ts";

/** 1. Today in Shanghai (YYYY-MM-DD); a due date before it has passed. */
const shanghaiDay = (now = Date.now()) => new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
/** Open items whose explicit `due` date is before today. Items without a due date are never returned. */
export function pastDue<T extends Pick<Item, "status" | "due">>(items: T[], now = Date.now()): T[] {
	const today = shanghaiDay(now);
	return items.filter(i => (i.status === "pending" || i.status === "onit") && typeof i.due === "string" && /^\d{4}-\d{2}-\d{2}$/.test(i.due) && i.due < today);
}

/** 3. Made by 4u or a session, not from a person's message: no chat behind it and an internal source. */
const INTERNAL = /^(4u|for you|.*\bsession\b.*)$/i;
export function isBacklog(i: { source?: string; sourceKey?: string }): boolean {
	if (i.sourceKey) return false;  // A chat or a card with a source key.
	return INTERNAL.test(String(i.source ?? "").trim());
}

/** 4. Meetings with at least one open todo for the user (⭐ marks todos naming him, see meetingNoteText). */
export function meetingsForUser(fresh: Msg[]): Msg[] {
	return fresh.filter(m => /- \[ \] ⭐/.test(m.text));
}

/** 5. A WeChat group not opted in by name or id (config wechatWorkGroups) is muted by default. */
export function wechatGroupMuted(src: Pick<Source, "kind" | "id" | "name" | "chat">, optIn: string[] = FORYOU_DEFAULTS.wechatWorkGroups): boolean {
	if (src.kind !== "wechat" || src.chat !== "group") return false;
	const name = String(src.name ?? "").replace(/^WeChat:\s*/, "");
	return !optIn.some(p => p && (src.id === p || name.toLowerCase().includes(p.toLowerCase())));
}
/** The names a chat partner goes by: the chat name plus any people-table aliases that match it (people.ts peopleNames). */
function namesFor(chatName: string, people: string[][]): string[] {
	const n = chatName.replace(/^[^:]+:\s*/, "").replace(/(老师|\s+\S*)$/, "").trim() || chatName;
	const hit = people.find(p => p.some(a => n.includes(a) || a.includes(n)));
	return [...new Set([n, ...(hit ?? [])])].filter(x => x.length >= 2);
}
/**
 * the user's own new message in a private chat with a person: open items about the same person from another chat
 * (by name or alias in the title, who or source) get a "replied" mark for 4u's review.
 */
export function crossReplies(o: { items: Item[]; src: Source; key: string; fresh: Msg[]; me: string; meAliases?: string[]; people: string[][] }): { id: string; replied: { channel: string; at: string; text: string } }[] {
	if (o.src.chat !== "private") return [];
	const mine = o.fresh.filter(m => isMe(m.sender, o.me, o.meAliases)).at(-1);
	if (!mine) return [];
	const names = namesFor(o.src.name, o.people);
	return o.items.filter(i => (i.status === "pending" || i.status === "onit") && i.sourceKey !== o.key && names.some(n => [i.title, i.who?.name, i.source].some(h => String(h ?? "").includes(n))))
		.map(i => ({ id: i.id, replied: { channel: o.src.name, at: mine.time, text: mine.text.replace(/\s+/g, " ").slice(0, 160) } }));
}



const EXCHANGE_S = 10 * 60;
const unix = (t: string, tzHours = 8) => { const m = t.match(/^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)(?::(\d\d))?$/); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)) / 1000 - tzHours * 3600 : Date.parse(t) / 1000 || 0; };
export function inExchange(o: { src: Pick<Source, "kind" | "chat">; msgs: Msg[]; fresh: Msg[]; me: string; meAliases?: string[]; tzHours?: number }): boolean {
	if (o.src.kind !== "wechat" || o.src.chat !== "private") return false;
	const last = unix(o.fresh.at(-1)?.time ?? "", o.tzHours);
	if (!last) return false;
	return o.msgs.some(m => isMe(m.sender, o.me, o.meAliases) && (t => t > 0 && t <= last && last - t <= EXCHANGE_S)(unix(m.time, o.tzHours)));
}
/** In such an exchange only an urgent pass (due today, or someone blocked on him) still raises a row. */
export function exchangeVerdict<V extends { pass: boolean; why: string; ids: string[]; urgent?: boolean }>(v: V, live: boolean): V {
	return live && v.pass && !v.urgent ? { ...v, pass: false, why: `the user is in this chat right now; not urgent (${v.why})`.slice(0, 200), ids: [] } : v;
}
