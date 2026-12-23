

/** @public for tests */
export function shortName(name: string): string {
	const n = name.replace(/\s*\(phi\)$/, "").replace(/^(Claude|Gemini)\s+/, "");
	const gpt = /^GPT-(\S+)\s+(.+)$/.exec(n);
	return gpt ? `${gpt[2]} ${gpt[1]}` : n;
}
export const shortModel = <M extends { id: string; name?: string }>(m: M | undefined): M | undefined => m?.name ? { ...m, name: shortName(m.name) } : m;
