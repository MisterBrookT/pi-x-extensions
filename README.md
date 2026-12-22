# pi-x

Two extensions for [Pi](https://github.com/earendil-works/pi): run a shell command in the background with `job`, or delegate work to named agents with `subagent`. Load either one on its own.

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

Run `npm test` to check both extensions. Tested with Pi 1.10.0 on macOS. The memory guard uses `ps` and a POSIX shell.

[MIT license](LICENSE) for pi-x. Dependencies retain their [own licenses](THIRD_PARTY_NOTICES.md).
