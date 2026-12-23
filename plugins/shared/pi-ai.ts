import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
// pi-ai's real package dir, found by Node's resolver from this file. Pi's loader aliases the bare
// "@earendil-works/pi-ai" specifier to an extension view, so neither a bare subpath import nor a path
// relative to the loader works (Pi 1.5 looked under pi-coding-agent/dist/core/extensions/).
const piAiDist = () => {
	try {
		const pkg = findPackageJSON("@earendil-works/pi-ai", import.meta.url);
		if (pkg) return join(dirname(pkg), "dist");
	} catch (e) { if ((e as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw e; }
	return dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-ai")));
};
export const piAi = async (rel: "providers/anthropic.js" | "providers/openai-codex.js" | "api/openai-codex-responses.js") => import(pathToFileURL(join(piAiDist(), rel)).href);
