// Fetch directly. External reader and repository checkout are separate opt-ins.
import { execFile } from "node:child_process";
import { lookup } from "node:dns/promises";
import { lstatSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import net from "node:net";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_CHARS = 40_000;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// ---- SSRF: only http(s) to public addresses; every DNS answer and every redirect hop is checked ----
const blocked = new net.BlockList();
for (const [a, p] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) blocked.addSubnet(a, p, "ipv4");
for (const [a, p] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) blocked.addSubnet(a, p, "ipv6");
const global6 = new net.BlockList();
global6.addSubnet("2000::", 3, "ipv6");
export const isPrivate = (ip: string) => {
  const v = net.isIP(ip);
  return v === 4 ? blocked.check(ip, "ipv4") : v !== 6 || !global6.check(ip, "ipv6") || blocked.check(ip, "ipv6");
};

class UnsafeDestination extends Error {}
export type Lookup = (host: string) => Promise<{ address: string }[]>;
export async function assertPublic(url: URL, dns: Lookup = h => lookup(h, { all: true })): Promise<string> {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new UnsafeDestination("Only http(s) URLs can be fetched");
  if (url.username || url.password) throw new UnsafeDestination("Blocked URL credentials");
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (/^(?:.*\.)?localhost\.?$/.test(host)) throw new UnsafeDestination(`Blocked internal host: ${host}`);
  const addrs = net.isIP(host) ? [{ address: host }] : await dns(host).catch(() => { throw new UnsafeDestination(`Cannot resolve ${host}`); });
  if (!addrs.length) throw new UnsafeDestination(`Cannot resolve ${host}`);
  for (const { address } of addrs) if (isPrivate(address)) throw new UnsafeDestination(`Blocked internal address for ${host}: ${address}`);
  return addrs[0]!.address;
}

export interface FetchDeps { fetch?: typeof fetch; lookup?: Lookup; signal?: AbortSignal; reader?: boolean; clone?: boolean; request?: typeof http.request }

function pinnedRequest(url: URL, address: string, headers: Record<string, string>, signal: AbortSignal, request?: typeof http.request): Promise<Response> {
  const family = net.isIP(address);
  return new Promise((resolve, reject) => {
    const req = (request ?? (url.protocol === "https:" ? https.request : http.request))(url, {
      agent: false, headers, signal, family,
      ...(url.protocol === "https:" && { rejectUnauthorized: true }),
      lookup: (_host, _options, callback) => callback(null, address, family),
    }, res => {
      const headers = new Headers();
      for (const [key, value] of Object.entries(res.headers)) if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
      const status = res.statusCode ?? 500;
      const body = [204, 205, 304].includes(status) ? null : Readable.toWeb(res) as ReadableStream<Uint8Array>;
      if (!body) res.resume();
      resolve(new Response(body, { status, headers }));
    });
    req.on("error", reject);
    req.end();
  });
}

async function guardedFetch(raw: string, deps: FetchDeps, accept = "text/html,text/plain,*/*;q=0.8"): Promise<Response> {
  let url = new URL(raw);
  const signal = deps.signal ? AbortSignal.any([deps.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000);
  for (let hop = 0; hop < 6; hop++) {
    const address = await assertPublic(url, deps.lookup);
    const headers = { "User-Agent": UA, Accept: accept, ...(accept === "text/plain" && { "X-Return-Format": "markdown" }) };
    const res = deps.fetch ? await deps.fetch(url, { redirect: "manual", headers, signal }) : await pinnedRequest(url, address, headers, signal, deps.request);
    const to = res.headers.get("location");
    if (res.status < 300 || res.status >= 400 || !to) return res;
    discard(res);
    try { url = new URL(to, url); } catch { throw new UnsafeDestination("Invalid redirect destination"); }
  }
  throw new UnsafeDestination("Too many redirects");
}

function discard(res: Response) { void res.body?.cancel().catch(() => {}); }

async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = value.subarray(0, MAX_BYTES - size);
    parts.push(chunk.byteLength === value.byteLength ? chunk : Uint8Array.from(chunk));
    if ((size += chunk.byteLength) >= MAX_BYTES) { void reader.cancel().catch(() => {}); break; }
  }
  return new TextDecoder().decode(Buffer.concat(parts));
}

export function htmlToText(html: string): { title?: string; text: string } {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim();
  const body = (html.match(/<(article|main)\b[\s\S]*<\/\1>/i)?.[0] ?? html)
    .replace(/<(script|style|noscript|svg|nav|footer|header|form)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<a\b[^>]*href="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, "[$2]($1)")
    .replace(/<h([1-6])\b[^>]*>/gi, (_m, n) => `\n\n${"#".repeat(Number(n))} `)
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/li|\/tr|p|div|tr)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'");
  const text = body.split("\n").map(l => l.replace(/[ \t]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { title, text };
}

/** Paragraphs containing the phrase (case-insensitive). */
export function findParagraphs(text: string, phrase: string): string {
  const p = phrase.toLowerCase();
  return text.split(/\n\s*\n/).filter(x => x.toLowerCase().includes(p)).join("\n\n");
}

async function direct(url: string, deps: FetchDeps): Promise<{ title?: string; text: string }> {
  const res = await guardedFetch(url, deps);
  if (!res.ok) { discard(res); throw new Error(`HTTP ${res.status}`); }
  const type = res.headers.get("content-type") ?? "";
  if (/pdf|image|audio|video|octet-stream|zip/i.test(type)) throw new Error(`unsupported ${type}`);
  const body = await readCapped(res);
  return /html|xml/i.test(type) || /^\s*</.test(body) ? htmlToText(body) : { text: body.trim() };
}

async function jina(url: string, deps: FetchDeps): Promise<{ title?: string; text: string }> {
  const res = await guardedFetch(`https://r.jina.ai/${url}`, deps, "text/plain");
  if (!res.ok) { discard(res); throw new Error(`Jina HTTP ${res.status}`); }
  const text = (await readCapped(res)).trim();
  return { title: text.match(/^Title: (.+)/m)?.[1], text: text.replace(/^[\s\S]*?Markdown Content:\n/, "") };
}

const exec = promisify(execFile);
/** github.com/<owner>/<repo> (optionally /tree/...): a shallow clone in a temp dir. */
export const githubRepo = (url: string) => url.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?(?:$|[#?]|\/tree\/)/);

async function cloneRepo(owner: string, repo: string): Promise<{ title: string; text: string }> {
  if (/^\.+$/.test(repo) || /^\.+$/.test(owner)) throw new Error("Blocked invalid repository name");
  const dir = join(mkdtempSync(join(tmpdir(), "phi-web-")), repo);
  await exec("git", ["-c", "credential.helper=", "-c", "http.followRedirects=false", "clone", "--depth", "1", "--quiet", `https://github.com/${owner}/${repo}.git`, dir], { timeout: 120_000, env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" } });
  const readme = readdirSync(dir).find(f => {
    if (!/^readme(\.|$)/i.test(f)) return false;
    const stat = lstatSync(join(dir, f));
    return stat.isFile() && stat.size <= MAX_BYTES;
  });
  const files = readdirSync(dir).filter(f => f !== ".git").join("  ");
  return { title: `${owner}/${repo}`, text: `Cloned to ${dir} (read files there).\n\nTop level: ${files}\n\n${readme ? readFileSync(join(dir, readme), "utf8") : "(no README)"}` };
}

export interface Page { url: string; via: "direct" | "jina" | "git"; title?: string; text: string }

export async function fetchPage(url: string, deps: FetchDeps = {}): Promise<Page> {
  const parsed = new URL(url);
  const gh = deps.clone && githubRepo(url);
  const reader = deps.reader === true && !parsed.search && !parsed.hash && !parsed.username && !parsed.password;
  let got: { title?: string; text: string };
  let via: Page["via"] = "direct";
  if (gh) { got = await cloneRepo(gh[1]!, gh[2]!); via = "git"; }
  else {
    try {
      got = await direct(url, deps);
      if (!got.text || (reader && got.text.length < 80)) throw new Error("empty page");
    } catch (error) {
      if (!reader || deps.signal?.aborted || error instanceof UnsafeDestination) throw error;
      got = await jina(url, deps).catch(e => { throw new Error(`${(error as Error).message}; Jina: ${e.message}`); });
      via = "jina";
    }
  }
  return { url, via, title: got.title, text: got.text };
}
