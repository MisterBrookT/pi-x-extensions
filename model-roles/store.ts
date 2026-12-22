import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMap, parseDocument } from 'yaml';

export const effort = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = typeof effort[number];
export type Ref = { provider: string; id: string };
export type Entry = Ref & { thinking?: Effort };
export const key = (m: Ref) => `${m.provider}/${m.id}`;
function isSuffix(value: string) {
  return value === 'inherit' || effort.includes(value as Effort);
}
export function format(m: Entry) {
  if (m.thinking) return `${key(m)}:${m.thinking}`;
  const colon = m.id.lastIndexOf(':');
  return colon >= 0 && isSuffix(m.id.slice(colon + 1)) ? `${key(m)}:inherit` : key(m);
}
export const roleName = /^[\w-]+$/;

function parseEntry(raw: unknown): Entry {
  if (typeof raw !== 'string') throw new Error('Role entries must be strings');
  const slash = raw.indexOf('/'), colon = raw.lastIndexOf(':');
  const suffix = raw.slice(colon + 1);
  const tagged = colon > slash && isSuffix(suffix);
  const id = raw.slice(slash + 1, tagged ? colon : undefined);
  if (slash < 1 || !id || /\s/.test(raw)) throw new Error('Invalid model entry in models.yaml');
  const thinking = tagged && suffix !== 'inherit' ? suffix as Effort : undefined;
  return { provider: raw.slice(0, slash), id, ...(thinking ? { thinking } : {}) };
}

function document(text: string) {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error('Invalid YAML in models.yaml');
  if (!isMap(doc.contents)) throw new Error('Expected a mapping of roles to model lists');
  return doc;
}

function table(doc: ReturnType<typeof document>): Record<string, Entry[]> {
  const pairs: [string, Entry[]][] = [];
  for (const [name, list] of doc.toJS({ mapAsMap: true, maxAliasCount: 0 }) as Map<unknown, unknown>) {
    if (typeof name !== 'string' || !roleName.test(name) || !Array.isArray(list)) throw new Error('Expected a role name and model list');
    const entries = list.map(parseEntry);
    if (new Set(entries.map(key)).size !== entries.length) throw new Error(`Duplicate model in ${name}`);
    pairs.push([name, entries]);
  }
  return Object.fromEntries(pairs);
}

export class RoleStore {
  readonly file: string;
  constructor(dir: string) { this.file = join(dir, 'models.yaml'); }

  private target() {
    const st = lstatSync(this.file, { throwIfNoEntry: false });
    const path = st?.isSymbolicLink() ? realpathSync(this.file) : this.file;
    if (st && !lstatSync(path).isFile()) throw new Error('Expected a regular role table file');
    return path;
  }

  read(): Record<string, Entry[]> {
    try {
      const path = this.target();
      return existsSync(path) ? table(document(readFileSync(path, 'utf8'))) : {};
    } catch { throw new Error('Cannot read models.yaml; check file permissions and role syntax.'); }
  }

  save(role: string, list: Entry[] | null) {
    if (!roleName.test(role)) throw new Error('Invalid role name');
    const path = this.target(), exists = existsSync(path);
    if (!exists && !list?.length) return;
    const doc = document(exists ? readFileSync(path, 'utf8') : '{}\n');
    table(doc); // Do not overwrite an invalid file, even if this edit might fix it.
    if (!list?.length) doc.delete(role);
    else doc.set(role, list.map(format));
    if (isMap(doc.contents)) doc.contents.flow = false;
    table(doc);
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, doc.toString(), { flag: 'wx', mode: exists ? lstatSync(path).mode & 0o777 : 0o600 });
      renameSync(temp, path);
    } finally { rmSync(temp, { force: true }); }
  }
}
