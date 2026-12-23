

import { registerStripPieces, STRIP_WIDTHS, stripValue, stripWidth } from "../shared/strip-registry.ts";
import { capWidth, wordCut } from "../shared/strip-render.ts";
import { registerKeys } from "../shared/keymap.ts";

const SAMPLE = [
	{ text: "A teammate asks if you can you check the eval numbers before the group meeting", fresh: true },
	{ text: "Project review draft is ready for a look", fresh: false },
];
registerStripPieces([
	{ id: "foryou", label: "4u strip", group: "attention", values: ["off", "when new", "always"], lean: "when new", full: "always" },
	{ id: "foryou.width", label: "4u max width", group: "attention", values: STRIP_WIDTHS, lean: "80", full: "full" },
], width => {
	const mode = stripValue("foryou"), rows = mode === "off" ? [] : SAMPLE.filter(r => mode === "always" || r.fresh);
	return rows.length ? ["─".repeat(width), ...rows.map(r => wordCut(r.text, capWidth(width, stripWidth("foryou"))))] : [];
});
registerKeys([
	{ key: "down", context: "empty-input", owner: "foryou", does: "focus the 4u strip's first item (the user 11-10: more frequent than subagents)" },
	{ key: "super+shift+y", context: "global", owner: "foryou", does: "open 4u: the waiting card, else the list" },
	{ key: "ctrl+\\", context: "global", owner: "foryou", does: "fold or unfold the 4u strip" },
]);
