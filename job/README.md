# job

A Pi extension with one tool, `job` (start, output, stop): a shell command that keeps running while the session works. When it ends, its result is sent into the session as a follow-up message. It also queues heavy calls to Pi’s `bash` tool when all slots are busy.

- Up to 4 jobs run at once; the latest 32 are kept. Jobs stop on shutdown and on branch switch.
- Memory guard (`memory.ts`): a job whose process tree passes `warnGB` (4) warns the session once; past `killGB` (8) or `maxProcs` (64 processes; warned at 80%) it is killed and its end message says why.
- Heavy slots (`slots.ts`): at most `heavySlots` (2) heavy commands (installs, test suites, browser runs) run at once per Pi agent directory, jobs and plain `bash` alike. A slot is a lock file holding the owner's pid; a dead owner's slot is freed.
- Limits are set through `JobOptions.limits`; defaults are in `defaults.ts`.

Files: `index.ts` (extension), `format.ts` (labels, progress, footer text), `memory.ts`, `slots.ts`, `defaults.ts`.
