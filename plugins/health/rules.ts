import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { dirname, join } from "node:path";


export type HealthConfig = { evening: [string, string]; days?: number[] };
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** The Phi config's `knobs.health` shape (Phi hands it over; plain Pi uses the same defaults the Phi config ships). */
export type HealthKnobs = { evening: { from: string; until: string }; days: string[] };
export const HEALTH_DEFAULTS: HealthKnobs = { evening: { from: "18:00", until: "07:00" }, days: ["Mon", "Tue", "Wed", "Thu", "Fri"] };
export function loadConfig(knobs: HealthKnobs = HEALTH_DEFAULTS): HealthConfig {
  return { evening: [knobs.evening.from, knobs.evening.until], days: knobs.days.map(d => DAYS.indexOf(d)).sort() };
}
const mins = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };



export function isEvening(d: Date, c: HealthConfig): boolean {
  const n = d.getHours() * 60 + d.getMinutes(), a = mins(c.evening[0]), b = mins(c.evening[1]);
  const start = a > b && n < b ? (d.getDay() + 6) % 7 : d.getDay();
  if (!(c.days ?? [1, 2, 3, 4, 5]).includes(start)) return false;
  return a <= b ? n >= a && n < b : n >= a || n < b;
}
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;


export function isUserText(text: string): boolean {
  const t = text.trim();
  return !(t.startsWith("/") || /^\[(4u|chat )/i.test(t));
}
export const hourKey = (d: Date) => `${dayKey(d)}-${d.getHours()}`;
export const warnText = (d: Date) => `It's ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}, evening. Time to wrap up.`;

export type WarnStore = { last(): string; mark(key: string): void };

/** Plain Pi's store: one small file shared by every session on this machine (the last writer wins, which is all it needs).
 *  Under Phi the hour lives in phi.db kv "health-warned-hour" (host.ts), as before. */
export function fileWarned(path = join(getAgentDir(), "health", "warned-hour")): WarnStore {
  return {
    last: () => { try { return readFileSync(path, "utf8").trim(); } catch { return ""; } },
    mark: hour => { mkdirSync(dirname(path), { recursive: true }); const t = `${path}.${process.pid}.tmp`; writeFileSync(t, hour); renameSync(t, path); },
  };
}
