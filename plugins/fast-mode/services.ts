import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { HostServices } from "../shared/host-services.ts";

type Model = { api?: string; provider?: string; id?: string };
type Target = "openai" | "anthropic" | "google";

// Plain Pi does not need an implementation. The adapter typechecks against this contract when linked.
export interface FastModeServices extends Required<Pick<HostServices, "kvGet" | "kvSet">> {
	isRoleApply(): boolean;
	isFastModeEnabled(): boolean;
	setFastModeEnabled(enabled: boolean): void;
	clearFastModeFallbacks(): void;
	fastModeTarget(model: Model | undefined): Target | undefined;
	fastModeActiveFor(model: Model | undefined): boolean;
	fastModeFellBack(model: Model): boolean;
	recordFastModeFallback(model: Model): void;
	consumeFastModeFallbackFeedback(model: Model): boolean;
	addAnthropicFastBeta(headers: Record<string, string | null>): void;
	applyFastMode(payload: unknown, target: Target): unknown;
	registerCapabilityAction(pi: ExtensionAPI, id: string, action: { verb: string; description: string; run(ctx: ExtensionContext): void | Promise<void> }): void;
}
