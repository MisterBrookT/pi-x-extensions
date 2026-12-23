import { askQuestion } from "../shared/ask-question.ts";

const SAVE = "Save", DONT = "Don't save";
export type Answer = { kind: "save" | "no" | "noui" } | { kind: "typed"; text: string };
type Ask = { id: string; question: string; context: string; events?: any };

/** Ask the user now. "noui" when the session has no dialog UI (headless helper, print mode). Unanswered: Don't save. */
export async function askUser(ctx: any, q: Ask): Promise<Answer> {
	if (!ctx?.hasUI || typeof ctx?.ui?.custom !== "function") return { kind: "noui" };
	const events = q.events ?? { on: () => () => {}, emit() {} };
	// The question context turns "- x" into a bullet; a true minus keeps removed lines readable.
	const context = q.context.replace(/^- /gm, "\u2212 ");
	try {
		const { result } = await askQuestion(events, q.id, { question: q.question, context, options: [{ label: SAVE, description: "Apply this change now" }, { label: DONT, description: "Change nothing" }] }, ctx, 1);
		if (!result) return { kind: "no" };
		if (result.wasCustom) return { kind: "typed", text: result.answer };
		return { kind: result.answer === SAVE ? "save" : "no" };
	} catch { return { kind: "noui" }; }
}

/** What the asking agent gets back when the user typed instead of choosing. */
export const typedText = (id: string, text: string) => `Not saved: the user typed a reply instead of Save. Nothing was written. Read their reply and act on it (discuss, change the proposal and ask again, or drop it):\nUser on proposal ${id}: ${text}`;

export const noUiText = "Not saved: this session cannot ask the user (no UI). Nothing was written. Ask the user in your reply, with the exact lines; do not retry or work around this.";
export const declinedText = "Not saved: the user chose Don't save. Nothing was written; do not retry.";
