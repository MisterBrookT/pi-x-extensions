import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { piAi } from "../shared/pi-ai.ts";
import { activation, type Activation } from "../account/opt-in.ts";

const PROVIDER_ID = "phi-anthropic";

/** Use Pi's native subscription auth for this ID, never its ambient API-key resolver. */
export async function nativeAnthropicProvider() {
	const { anthropicProvider } = await piAi("providers/anthropic.js") as typeof import("@earendil-works/pi-ai/providers/anthropic");
	const native = anthropicProvider({ claudeCodeToolNames: false });
	return {
		...native,
		id: PROVIDER_ID,
		name: "Anthropic Subscription (Pi)",
		auth: { oauth: native.auth.oauth },
		getModels: () => native.getModels().map(model => ({ ...structuredClone(model), provider: PROVIDER_ID })),
		...(native.getAllModels && { getAllModels: () => native.getAllModels!().map(model => ({ ...structuredClone(model), provider: PROVIDER_ID })) }),
	};
}

export default async function registerAnthropic(pi: ExtensionAPI, options: { activation?: Activation } = {}) {
	if (activation(pi, options.activation).anthropic !== true) return;
	pi.registerProvider(await nativeAnthropicProvider());
}
