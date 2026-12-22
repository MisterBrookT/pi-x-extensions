import { effort, format, key, type Effort, type Entry, type Ref, type RoleStore } from './store.ts';

type UI = { select(title: string, options: string[]): Promise<string | undefined> };
export function eligibleModels<T extends Ref>(available: T[], scope: readonly { model: Ref }[], configured: boolean, emptyScope: 'all' | 'none' = 'all'): T[] {
  if (!configured && !scope.length) return emptyScope === 'all' ? available : [];
  const keys = new Set(scope.map(({ model }) => key(model)));
  return available.filter(model => keys.has(key(model)));
}

export async function editRole(ui: UI, store: RoleStore, role: string, eligible: Ref[]) {
  const initial = store.read();
  const draft = [...(Object.hasOwn(initial, role) ? initial[role] ?? [] : [])];
  const chooseModel = async (at = -1) => {
    const choices = new Map(eligible.filter(m => !draft.some((x, i) => i !== at && key(x) === key(m))).map(m => [key(m), m]));
    if (!choices.size) {
      await ui.select('No other models available in scope', ['Back']);
      return;
    }
    const chosen = choices.get(await ui.select('Available models in scope', [...choices.keys()]) ?? '');
    if (!chosen) return;
    const thinking = draft[at]?.thinking;
    const entry: Entry = { provider: chosen.provider, id: chosen.id, ...(thinking ? { thinking } : {}) };
    if (at < 0) draft.push(entry); else draft[at] = entry;
  };
  const editEntry = async (at: number) => {
    const row = draft[at];
    if (!row) return;
    const actions = ['Replace', 'Effort', 'Remove', ...(at > 0 ? ['Move up'] : []), ...(at + 1 < draft.length ? ['Move down'] : [])];
    switch (await ui.select(format(row), actions)) {
      case 'Replace': await chooseModel(at); break;
      case 'Effort': {
        const value = await ui.select('Effort', ['Inherit', ...effort]);
        if (value === 'Inherit') delete row.thinking;
        else if (value && effort.includes(value as Effort)) row.thinking = value as Effort;
        break;
      }
      case 'Remove': draft.splice(at, 1); break;
      case 'Move up': { const other = draft[at - 1]; if (other) { draft[at - 1] = row; draft[at] = other; } break; }
      case 'Move down': { const other = draft[at + 1]; if (other) { draft[at + 1] = row; draft[at] = other; } break; }
    }
  };
  for (;;) {
    const rows = draft.map((m, i) => `${i + 1}. ${format(m)}`);
    const answer = await ui.select(`Role: ${role}`, [...rows, 'Add', 'Clear', 'Save']);
    if (!answer) return;
    if (answer === 'Add') await chooseModel();
    else if (answer === 'Clear') draft.length = 0;
    else if (answer === 'Save') { store.save(role, draft); return; }
    else if (rows.includes(answer)) await editEntry(rows.indexOf(answer));
  }
}
