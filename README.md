# pi-x

Independent [Pi](https://github.com/earendil-works/pi) extensions. Load only the ones you want with `-e`. Each example assumes you are in this checkout and have run `npm ci --ignore-scripts` with Node.js 24.

See the [extension guide](extensions.md) for all 26 entrypoints, local data, external services and opt-in settings. This is a source checkout, not a global startup bundle.

## Choose models by role

```sh
./node_modules/.bin/pi -e ./model-roles/index.ts -e ./context/index.ts
```

Run `/model-roles reviewer` to order models in scope and set effort. Save, then use `/use-model-role reviewer` once or `/follow-model-role reviewer` to follow changes. A role does not register a subagent. See [role settings](model-roles/README.md) for fallback and manual overrides.

Run `/context` to see what takes up space. Add an optional [context cap](context/README.md) to lower the active window and let Pi compact sooner. Without a cap file, reporting leaves the window alone.

## Track a plan or ask for a decision

```sh
./node_modules/.bin/pi -e ./todo/index.ts -e ./question/index.ts
```

Ask Pi to track a task with `update_plan`. Use [`/todo`](todo/README.md) to see the steps on the active branch. The [question tool](question/README.md) uses Pi’s terminal dialogs. You can type your own answer, edit a group of answers before submitting, or cancel without sending a partial reply.

## Run a job

From this checkout, with Node.js 24 and npm:

```sh
npm ci --ignore-scripts
./node_modules/.bin/pi -e ./job/index.ts
```

Ask Pi to run `printf 'ready\n'` with the job tool. You can keep working while it runs. The result comes back to the same session. Use the returned job ID to check output or stop the command.

Jobs need a persistent terminal or RPC session. They stop when you exit Pi or switch branches in the session. The extension also limits concurrent heavy commands in Pi’s bash tool. See [job limits](job/README.md).

## Delegate a task

If you already have a trusted agent named `reviewer` configured for [pi-subagents](https://github.com/nicobailon/pi-subagents), load the wrapper with an explicit allowlist:

```sh
SUBAGENT_ALLOWED_AGENTS=reviewer ./node_modules/.bin/pi -e ./subagents/index.ts
```

The [wrapper](subagents/README.md) supplies no default agents. It limits the tool interface, not operating system access. Jobs and agents can run commands with your permissions. Use a trusted checkout and avoid putting secrets in command arguments or output.

Run `npm run test:portable` for role, context, plan and question checks. `npm run test:slow` exercises these extensions in isolated Pi sessions with scripted dialogs and local model fixtures. `npm test` includes all extension tests. The checkout installs Pi 1.11.0. Pi 1.10.0 remains supported. The memory guard uses `ps` and a POSIX shell.

[MIT license](LICENSE) for pi-x. Dependencies retain their [own licenses](THIRD_PARTY_NOTICES.md).
