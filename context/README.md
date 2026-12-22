# Context usage and session limits

Load `./node_modules/.bin/pi -e ./context/index.ts`. Run `/context` to see Pi's current token count, effective window and estimated usage by source. The command prints sanitized tool names and counts, not message bodies. It never sends a prompt or exports files. Pi may report usage as unknown just after compaction. The estimates use Pi's projected messages, active schemas and current system prompt, not billing data.

## Optional cap

With no file, Pi keeps its normal window. To lower it, create `context-cap.json` in Pi's selected agent directory (normally `~/.pi/agent`). For example:

```json
{
  "default": 64000,
  "overrides": {
    "example/team/long": 96000
  }
}
```

Replace the example key with an exact `provider/model` from Pi. An override replaces the default. Both are positive integer token counts. A model with a 48,000-token window still gets 48,000. The extension never increases the catalog window, changes a provider, or writes Pi settings.

Pi checks its own automatic compaction threshold: **window minus reserveTokens**. With the above default and Pi's standard 16,384 reserve, the threshold is 47,616 tokens. The cap must leave room for both Pi's reserve and keep-recent budgets, including any per-model overrides. An incompatible reduction is skipped with a warning. Disabling automatic compaction in Pi keeps it disabled. Changing models does not itself start a summary. A subsequent prompt can trigger normal Pi compaction, including one or more billable summary requests. Use `/compact` before switching if the history might not fit the smaller model.

## Boundaries

- The extension uses Pi's session-only model setter with a copy of the selected physical model, preserving its effective effort. Pi checks configured auth and records model changes in session history. The extension does not probe providers, alter the shared registry, or touch global defaults.
- It checks the file at session start, on model changes, and before idle user input. Replace or remove the file, then send a normal prompt to recheck it. A malformed file warns and keeps the last readable policy in this session. Removing it restores the prior native ceiling. A same-ID selection or a provider refresh can replace the copy without emitting a model event; the next idle input reapplies it.
- This controls Pi's window and compaction decisions, **not** request size, spending, or a provider's output limit. It never truncates a message, forces compaction or retries a failed request. A single large input can still overflow. Virtual routers select a physical model after these hooks, so they are not capped here. Load the extension in each session that needs it.
- For a fixed catalog-wide override, use Pi's native [model configuration](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models-configuration.md) instead.
