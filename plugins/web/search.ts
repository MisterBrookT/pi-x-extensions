// Public searches use Exa, then DuckDuckGo. No model or credential access.
interface Hit { title: string; url: string; snippet: string }
export interface Found { provider: string; answer?: string; results: Hit[] }
export interface Opts { numResults: number; signal?: AbortSignal; fetch?: typeof fetch }
export type Provider = { name: string; run: (query: string, opts: Opts) => Promise<Found> };

const TIMEOUT_MS = 60_000;
const signalOf = (s?: AbortSignal, ms = TIMEOUT_MS) => (s ? AbortSignal.any([s, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));
const redact = (m: string) => m.replace(/(Bearer\s+|sk-ant-\w+-)[\w.-]+/gi, "$1[redacted]");

async function post(url: string, headers: Record<string, string>, body: unknown, opts: Opts, ms?: number): Promise<string> {
  const res = await (opts.fetch ?? fetch)(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: signalOf(opts.signal, ms) });
  const text = await res.text();
  if (!res.ok) throw new Error(redact(`HTTP ${res.status}: ${text.slice(0, 200)}`));
  return text;
}

/** Each `data:` JSON payload of an SSE body (or the body itself when it is plain JSON). */
function sseEvents(text: string): any[] {
  const t = text.trim();
  if (t.startsWith("{")) try { return [JSON.parse(t)]; } catch { /* fall through */ }
  return t.split("\n").filter(l => l.startsWith("data:")).flatMap(l => { try { return [JSON.parse(l.slice(5))]; } catch { return []; } });
}

function dedupe(hits: Hit[], n: number): Hit[] {
  const seen = new Set<string>();
  return hits.filter(h => h.url && !seen.has(h.url) && seen.add(h.url)).slice(0, n);
}

// ---- Exa free MCP ----
export function parseExa(text: string, n: number): Found {
  const rpc = sseEvents(text).find(e => e.result || e.error);
  if (!rpc) throw new Error("Exa: empty response");
  if (rpc.error) throw new Error(`Exa: ${rpc.error.message ?? "error"}`);
  if (rpc.result._meta?.["ai.exa/rateLimited"] || rpc.result.isError) throw new Error(`Exa: ${rpc.result.content?.[0]?.text ?? "rate limited"}`);
  const body: string = rpc.result.content?.find((c: any) => c.type === "text")?.text ?? "";
  const hits = body.split(/^(?=Title: )/m).map(block => {
    const url = block.match(/^URL: (.+)/m)?.[1]?.trim() ?? "";
    const title = block.match(/^Title: (.+)/m)?.[1]?.trim() || url;
    const text = block.split(/\n(?:Text|Highlights):\s*/)[1] ?? "";
    return { title, url, snippet: text.replace(/\n---\s*$/, "").replace(/\s+/g, " ").trim().slice(0, 300) };
  });
  return { provider: "exa", results: dedupe(hits, n) };
}

export const exaProvider: Provider = {
  name: "exa",
  run: async (query, opts) => parseExa(await post("https://mcp.exa.ai/mcp", { Accept: "application/json, text/event-stream" },
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "web_search_exa", arguments: { query, numResults: opts.numResults } } }, opts, 20_000), opts.numResults),
};

// ---- DuckDuckGo HTML ----
const unhtml = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x?27;/g, "'").replace(/\s+/g, " ").trim();

export function parseDuckDuckGo(html: string, n: number): Found {
  if (/anomaly-modal|challenge-form/.test(html)) throw new Error("DuckDuckGo bot check");
  const hits: Hit[] = [];
  for (const block of html.split(/class="result results_links/).slice(1)) {
    if (/result--ad/.test(block.slice(0, 200))) continue;
    const a = block.match(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!a) continue;
    let url = a[1]!.replace(/&amp;/g, "&");
    try { const u = new URL(url, "https://html.duckduckgo.com"); url = u.searchParams.get("uddg") ?? u.href; } catch { continue; }
    hits.push({ title: unhtml(a[2]!), url, snippet: unhtml(block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/)?.[1] ?? "") });
  }
  return { provider: "duckduckgo", results: dedupe(hits.filter(h => /^https?:/.test(h.url)), n) };
}

export const duckDuckGoProvider: Provider = {
  name: "duckduckgo",
  async run(query, opts) {
    const res = await (opts.fetch ?? fetch)(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      headers: { Accept: "text/html", "User-Agent": "Mozilla/5.0 (compatible; phi/1.0)" }, signal: signalOf(opts.signal, 20_000),
    });
    if (!res.ok || res.status === 202) throw new Error(`DuckDuckGo HTTP ${res.status}`);
    return parseDuckDuckGo(await res.text(), opts.numResults);
  },
};

// ---- chain ----
export const providersFor = (): Provider[] => [exaProvider, duckDuckGoProvider];

export async function searchChain(query: string, providers: Provider[], opts: Opts): Promise<Found & { errors: string[] }> {
  const errors: string[] = [];
  for (const p of providers) {
    if (opts.signal?.aborted) break;
    try {
      const found = await p.run(query, opts);
      if (found.answer || found.results.length) return { ...found, errors };
      errors.push(`${p.name}: no results`);
    } catch (e) {
      errors.push(`${p.name}: ${redact(e instanceof Error ? e.message : String(e))}`);
    }
  }
  throw new Error(errors.join("; ") || "aborted");
}
