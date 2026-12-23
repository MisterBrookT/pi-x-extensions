import { defaultDataDir } from "./proactive.ts";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Msg, Source } from "./proactive.ts";
import { personText, relevantPeople } from "./people.ts";
import { markMemorySeen, memorySeenAt, memoryUnseen } from "./memory-badge.ts";

export interface CardEdit { card: string; add: string[]; remove: string[] }

const norm = (l: string) => l.trim().replace(/^[-*]\s*/, "").replace(/^\d{4}-\d{2}-\d{2}:\s*/, "").replace(/\s*\(from [^)]*\)$/, "");
// Old generated sections of the index (people.md one-liners): cut when read.
const OLD_GENERATED = ["## People (generated", "## Cards"];



export function memoryTarget(p: { target?: string }): string | undefined {
	const t = String(p.target ?? "").trim().toLowerCase();
	return t === "user" ? "index" : undefined;
}

/** The one card name: "index" (SKILL.md). */
export function cardName(raw: unknown): string | undefined {
	return String(raw ?? "").trim().replace(/\.md$/, "") === "index" ? "index" : undefined;
}

/** Use an explicit memory root for the default profile; scratch data directories stay self-contained. */
export function memoryHome(dir: string) {
	const root = process.env.FORYOU_MEMORY_DIR || join(dir, "memory");
	return { root, index: join(root, "SKILL.md"), writable: !!process.env.FORYOU_MEMORY_DIR || resolve(dir) !== resolve(defaultDataDir()) };
}
export const memoryDir = (dir: string) => memoryHome(dir).root;

const read = (f: string) => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
const put = (f: string, t: string) => { mkdirSync(dirname(f), { recursive: true }); const tmp = `${f}.${process.pid}.tmp`; writeFileSync(tmp, t); renameSync(tmp, f); };

/** One card's text. */
function readCard(dir: string, name: string): string | undefined {
	const { index: f, writable } = memoryHome(dir);
	return writable && name === "index" && existsSync(f) ? read(f) : undefined;
}
function putCard(dir: string, _name: string, text: string) {
	const { index, writable } = memoryHome(dir);
	if (!writable) throw new Error("Configure FORYOU_MEMORY_DIR before saving user memory");
	put(index, text);
}
/** @public */
export const readIndex = (dir: string) => readCard(dir, "index") ?? "";

const cut = (index: string) => { const i = OLD_GENERATED.map(g => index.indexOf(`\n${g}`)).filter(i => i >= 0); return (i.length ? index.slice(0, Math.min(...i)) : index).trimEnd(); };

/** What the judge reads: the index, then each person the messages touch (people table). */
export function memoryForPrompt(dir: string, o: { msgs: Msg[]; source?: Source; extra?: string }): string {
	const index = cut(readIndex(dir)).trim();
	const people = relevantPeople(dir, o);
	return [index || "(empty)", ...(people.length ? [`## People\n${people.map(p => `- ${personText(p)}`).join("\n")}`] : [])].join("\n\n");
}

/** Apply edits to cards. New lines get a date and the source; a new card starts with a "# name" title. */
export function applyCardEdits(dir: string, edits: CardEdit[], o: { source?: string; now?: Date } = {}): { card: string; added: string[]; removed: string[] }[] {
	return editCards(dir, edits, o).map(({ card, added, removed, text }) => { putCard(dir, card, text); return { card, added, removed }; });
}
function editCards(dir: string, edits: CardEdit[], o: { source?: string; now?: Date } = {}): { card: string; added: string[]; removed: string[]; text: string }[] {
	const day = (o.now ?? new Date()).toISOString().slice(0, 10);
	const changes: { card: string; added: string[]; removed: string[]; text: string }[] = [];
	for (const e of edits) {
		const name = cardName(e.card);
		if (!name) continue;
		const old = readCard(dir, name) ?? "# About the user\n";
		const drop = new Set(e.remove.map(norm));
		const removed: string[] = [];
		const lines = old.split("\n").filter(l => { if (l.trim() && !l.startsWith("#") && drop.has(norm(l))) { removed.push(l.trim()); return false; } return true; });
		const have = new Set(lines.map(norm));
		const added = e.add.map(l => l.trim()).filter(Boolean).filter(l => !have.has(norm(l)) && (have.add(norm(l)), true))
			.map(l => `- ${day}: ${norm(l)}${o.source ? ` (from ${o.source})` : ""}`);
		if (!added.length && !removed.length) continue;
		changes.push({ card: name, added, removed, text: [...lines.join("\n").trimEnd().split("\n"), ...added].join("\n") + "\n" });
	}
	return changes;
}

/** What remember would change, without writing: the card and the exact dated lines added and removed. */
export function previewMemoryEdit(dir: string, card: string, add: string[], remove: string[], source: string, now = new Date()): { card: string; added: string[]; removed: string[] } | undefined {
	const [c] = editCards(dir, [{ card, add, remove }], { source, now });
	return c && { card: c.card, added: c.added, removed: c.removed };
}

/** the user said Save to remember: write the card now and log it to memory.log. */
export function saveMemoryEdit(dir: string, card: string, add: string[], remove: string[], source: string, now = new Date()) {
	const ch = applyCardEdits(dir, [{ card, add, remove }], { source, now });
	if (ch.length) logCardChanges(join(dir, "memory.log"), ch, now);
	return ch;
}

export function logCardChanges(file: string, changes: { card: string; added: string[]; removed: string[] }[], now = new Date()) {
	const stamp = now.toISOString();
	const lines = changes.flatMap(c => [...c.added.map(l => `${stamp} ${c.card} + ${l}`), ...c.removed.map(l => `${stamp} ${c.card} - ${l}`)]);
	if (lines.length) appendFileSync(file, lines.join("\n") + "\n");
}

// What the user sees: recent memory changes (from memory.log), how many he has not looked at, and removing one.
export interface MemoryChange { at: string; card: string; op: "+" | "-"; line: string }
function memoryChanges(dir: string, limit = 40): MemoryChange[] {
	let text = ""; try { text = readFileSync(join(dir, "memory.log"), "utf8"); } catch { return []; }
	const out: MemoryChange[] = [];
	for (const l of text.split("\n")) {
		const m = l.match(/^(\S+) (\S+) ([+-]) (.+)$/);
		if (m && cardName(m[2])) out.push({ at: m[1], card: cardName(m[2])!, op: m[3] as "+" | "-", line: m[4] });
	}
	return out.slice(-limit).reverse();
}
export { markMemorySeen, memoryUnseen };

/** The Memory view: every card (index first) and the recent changes. Only this folder; nothing else is readable. */
export function memoryView(dir: string) {
	return { cards: [{ name: "index", text: readIndex(dir) }].filter(c => c.text.trim()), changes: memoryChanges(dir), seenAt: memorySeenAt(dir), unseen: memoryUnseen(dir) };
}

/** the user rewrites one line (from the view): remove the old, add the new, both logged. */
export function editMemoryLine(dir: string, card: string, line: string, text: string, now = new Date()): boolean {
	if (!text.trim()) return removeMemoryLine(dir, card, line, now);
	const ch = applyCardEdits(dir, [{ card, add: [text.trim()], remove: [line] }], { source: "user", now });
	if (ch.length) logCardChanges(join(dir, "memory.log"), ch, now);
	return ch.some(c => c.removed.length > 0);
}

/** the user removes one line (from the view). Logged like any other change. */
export function removeMemoryLine(dir: string, card: string, line: string, now = new Date()): boolean {
	const ch = applyCardEdits(dir, [{ card, add: [], remove: [line] }], { now });
	if (ch.length) logCardChanges(join(dir, "memory.log"), ch, now);
	return ch.some(c => c.removed.length > 0);
}

/** What a line's owner session reads each turn: about the user. The line's own rules are its folder's AGENTS.md (Pi loads it). */
export function lineMemory(dir: string, _lineId?: string): string {
	return cut(readIndex(dir)).trim();
}
