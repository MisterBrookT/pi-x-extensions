# subagents

A Pi extension that exposes the `subagent` tool of the installed upstream `pi-subagents` package through a small contract: `start`, `status`, `steer`, `stop`.

- Allowed agents are named by `SUBAGENT_ALLOWED_AGENTS` (comma separated). There is no default list, and an empty one fails at load.
- Only the `subagent` tool is registered. The wrapper filters other tool registrations, slash commands, shortcuts, calls to Pi’s `exec` API and UI notices from event handlers. This is not a sandbox for subprocesses or agents. Results still reach the session as messages.
- A `start` takes `tasks` (agent, task), optional `worktree` and `context` (`fresh` or `fork`). Several tasks run in parallel; task text is passed as data.
- The tool does not accept scheduling, workflows, missions, per-call model choice or supervisor arguments.

Files: `contract.ts` (schema and request translation), `wrap.ts` (allowlist over the host), `index.ts` (extension entry).
`pi-subagents` is an MIT-licensed dependency, not bundled; see [third-party notices](../THIRD_PARTY_NOTICES.md).
