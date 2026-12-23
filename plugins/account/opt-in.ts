import { readFileSync } from 'node:fs';
import { getAgentDir } from '@earendil-works/pi-coding-agent';
import { join } from 'node:path';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export const ACCOUNT_ACTIVATION_QUERY = 'pi-extensions:account-activation:query';
export type Activation = Readonly<{ account?: boolean; anthropic?: boolean; codex?: boolean; google?: boolean }>;

/** This file contains switches only; do not inspect account inventories or credentials here. */
export function activation(pi: Pick<ExtensionAPI, 'events'>, supplied?: Activation): Activation {
	if (supplied !== undefined) return supplied;
	const bag: { activation?: Activation } = {};
	pi.events?.emit?.(ACCOUNT_ACTIVATION_QUERY, bag);
	if (bag.activation !== undefined) return bag.activation ?? {};
	const agent = getAgentDir();
	const file = join(agent, 'extensions', 'account', 'activation.json');
	try {
		const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
		return value && typeof value === 'object' && !Array.isArray(value) ? value as Activation : {};
	} catch { return {}; }
}

/** Aggregate routing and reporting inspect every family, even if its wrapper is not selected. */
export const accountActive = (policy: Activation): boolean =>
	policy.account === true && policy.anthropic === true && policy.codex === true && policy.google === true;
