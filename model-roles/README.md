# Model roles

A role is an ordered list, not an agent or an account. Start with `./node_modules/.bin/pi -e ./model-roles/index.ts`. Pi keeps its own model picker, scope settings, cycling shortcuts and sign-in.

1. Run `/model-roles reviewer`. Add available models in scope. Select a row to replace it, change effort, move it up or down, or remove it. **Save** writes the list. Clear then Save deletes it. Escape leaves the editor without saving.
2. Run `/use-model-role reviewer` to select once, or `/follow-model-role reviewer` to follow subsequent changes. Neither writes Pi's default model.
3. Run `/follow-model-role` for status. Use `/follow-model-role off` to stop following. You can also start Pi with `--follow-model-role reviewer`.

## Shared file, separate sessions

Use `models.yaml` in Pi's selected agent directory (normally `~/.pi/agent`). Replace these examples with IDs from your own catalog:

```yaml
reviewer:
  - example/team/large:high
  - alternate/fast:low
```

No default roles are supplied. Names use letters, numbers, underscores and hyphens. `off` stops following. An entry is `provider/id[:effort]`. Effort can be `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` or `inherit`. Pi clamps effort to model capabilities. A suffix like `:free` or `:0` stays part of the ID. For a literal ID ending in an effort, use `example/name:low:inherit`. Reading never creates the file. Save uses atomic replacement and follows an existing symlink to its target. Use a trusted folder and avoid simultaneous edits to the same list.

Following is opt-in per session. The extension reads the shared file on idle session start, branch changes, before ordinary input and after a non-aborted run settles. No background polling. Sessions see edits at their next boundary. The extension records the followed role, last applied selection and pins in a custom session entry. Resume uses the active branch, not another session's state.

A different manual model pauses following. A changed effort stays pinned across later switches. At launch `--model` or `--provider` pins the model; `--thinking` pins effort. Run `/follow-model-role reviewer` again to clear pins. The comparison uses the actual selection at the next boundary: a same-ID reset that restores the same effort is not a new pin.

## Selection and fallback

Selection checks the role in order against Pi's available catalog and current scope, then optional local availability data. A rejected or throwing check or a rejected Pi model selection skips that entry. At most eight in-scope candidates are considered per selection by default. A current matching model need not be selected again. In an actively followed session, an exhausted list or unreadable file blocks the next ordinary idle input with a warning. Fix the list or stop following, then send the prompt yourself. A failed explicit command does not opt you in.

No provider probes, request replay or account rotation. Pi still checks auth on model selection. Queued or steering messages during a run are not new selection points. External changes to native settings may need a Pi reload or new session. No setting and no CLI scope means all available models. An explicitly empty list also means all by default, as in Pi. A nonempty scope resolving to no matches selects nothing.

## Supply local availability

Load this wrapper **instead of** the default extension. Place it next to the `model-roles` directory. The callback uses an in-memory snapshot; it need not access a credential or send a request.

```ts
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { registerModelRoles } from './model-roles/index.ts';

const unavailable = new Set(['example/team/large']);

export default function (pi: ExtensionAPI) {
  registerModelRoles(pi, {
    emptyScope: 'none',
    limit: 4,
    isAvailable: ({ provider, id }) => !unavailable.has(`${provider}/${id}`),
  });
}
```

`emptyScope: 'none'` denies an explicitly empty settings list or `--models ''`, not an absent scope. `limit` must be a positive integer. `isAvailable` may return a boolean or promise; `undefined` defers to Pi. Use a fast local observation. SDK hosts can pass `argv` for CLI intent and `agentDir` (a folder or a function returning one) for storage. Keep credentials, quota collection and account policy outside the extension.
