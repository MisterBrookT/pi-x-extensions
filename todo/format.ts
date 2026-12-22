// From Phi's plan-state.ts (MIT); see THIRD_PARTY_NOTICES.md for source and terms.
type Status = "pending" | "in_progress" | "completed";
/** One step. `after` holds 1-based step numbers that must finish first. */
export interface Step { step: string; status: Status; after?: number[]; job?: string }

const MARK: Record<Status, string> = { completed: "[✓]", in_progress: "[→]", pending: "[ ]" };
const unmet = (s: Step, plan: Step[]) => s.status === "completed" ? [] : (s.after ?? []).filter(n => plan[n - 1]?.status !== "completed");

/** "[✓] step", "[→] step", "[ ] step (after 2)": unfinished prerequisites inline; none means it can start now. */
export const formatPlan = (plan: Step[]): string => plan.map(s => {
  const u = unmet(s, plan);
  return `${MARK[s.status]} ${s.step}${s.job ? ` (waits on job ${s.job})` : ""}${u.length ? ` (after ${u.join(", ")})` : ""}`;
}).join("\n");
