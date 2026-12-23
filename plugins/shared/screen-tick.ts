

import { interval, stopInterval } from "./timers.ts";

type Tui = { requestRender(): void };
export type TickSub = { ms: number; tui?: Tui; fn?: () => void };
type Entry = TickSub & { last: number };
type State = { subs: Map<string, Entry>; busy: boolean; period: number; timer?: ReturnType<typeof setInterval> };
const st = (): State => ((globalThis as any).__phiScreenTick ??= { subs: new Map(), busy: false, period: 0 });

function tick() {
	const s = st(), now = Date.now(), paint = new Set<Tui>();
	for (const e of [...s.subs.values()]) {
		if (now - e.last < e.ms - 5) continue;
		e.last = now;
		if (e.fn) { try { e.fn(); } catch {} }
		if (e.tui && !s.busy) paint.add(e.tui);
	}
	for (const t of paint) { try { t.requestRender(); } catch {} }
}

/** The one interval's period: idle = fastest subscriber; busy = fastest one with data work (the loader repaints). */
function resync() {
	const s = st();
	let period = 0;
	for (const e of s.subs.values()) if (e.fn || !s.busy) period = period ? Math.min(period, e.ms) : e.ms;
	if (period === s.period) return;
	s.period = period;
	stopInterval("screen-tick");
	s.timer = period ? interval("screen-tick", tick, period) : undefined;
}

export function tickSubscribe(key: string, sub: TickSub) {
	const s = st(), old = s.subs.get(key);
	s.subs.set(key, { ...sub, last: old?.last ?? Date.now() });
	resync();
}
export function tickUnsubscribe(key: string) { if (st().subs.delete(key)) resync(); }
/** Pi's working loader is spinning (agent_start .. agent_end). */
export function setLoaderBusy(on: boolean) { const s = st(); if (s.busy === on) return; s.busy = on; resync(); }
/** @public used by tests via jiti */
export const tickKeys = () => [...st().subs.keys()];
