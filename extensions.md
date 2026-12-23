# Choose extensions

This is a source checkout for Pi 1.10.0 or 1.11.0, not an npm release or a replacement for a running Phi host. The lockfile selects Pi 1.11.0. Keep the Pi SDK packages on the same version. With Node 24, run `npm ci --ignore-scripts` in the checkout. Pass one `-e` per extension:

```sh
./node_modules/.bin/pi -e ./plugins/mermaid/index.ts -e ./plugins/footer/index.ts
```

[extensions.json](extensions.json) lists all 26 paths. It's an inventory, **not** an automatic startup list. Only load code you trust. Pi extensions run with the permissions of your process. The [main guide](README.md) covers job, subagents, todo, question, context and model-roles. The subagent wrapper requires a nonempty allowlist of agents you supply.

The remaining paths are `./plugins/<name>/index.ts`. The agent directory is the one Pi selected (normally `~/.pi/agent`). Use a separate `PI_CODING_AGENT_DIR` to try these with a clean profile. That directory is not a sandbox. Avoid inheriting host settings. Restart after changing switches.

## Local tools and data

- **history** indexes the current saved session in a local SQLite database. It stores text from messages and summaries in readable form, even after compaction. Search results can enter model context. **health** shows local machine and session information and can give evening reminders. Set `PHI_HISTORY_ALL=1` only to allow cross-session lookup and health reports, including command history. The session and database overrides are `PHI_SESSIONS_DIR` and `PHI_HISTORY_DB`.
- **chat** supports a local board and message queue. `PI_CHAT_BOARD=1` joins it, publishes a name, working directory and status, and allows local messages to wake a session. Board records and message logs are shared under `chat/`. A nonempty `PHI_CHAT_OFF` prevents enrollment. **foryou** manages local items and people under `foryou/`; it does not install a messaging daemon. `PI_FORYOU_POLL=1` enables periodic checks. Set `FORYOU_MEMORY_DIR` explicitly for personal memory.
- **agents** reads trusted executable `agents.config.ts` from the agent directory. Use `/agent` to list roles. A role can restrict the active tools and change the prompt. Set `PHI_ROLE_MODELS_ENABLE=1` to apply scoped choices from [models.yaml](model-roles/README.md) at role entry. This is separate from following a role interactively.
- **session** registers a manual follow-up check. Automatic checks require `PHI_CHECK_AUTO=1`. Board transport requires `PHI_SESSION_BOARD=1`. Starting, ending and restarting managed sessions require a compatible local host and `PHI_SESSION_HOST=1`. The host also supplies workflows, **state** logging and **fast-mode** provider controls. Without that host these features report their limits.
- **resume** can continue an interrupted turn after a reload. `PHI_RESUME_ENABLE=1` allows a fresh matching marker to trigger a model turn. Follow-ups and resumed turns may incur charges.

## Terminal

**editor** and **footer** customize interactive Pi. Dictionary completion and model key handling require `PHI_EDITOR_DICTIONARY=1` and `PHI_EDITOR_MODEL_KEYS=1`, respectively. **mermaid** follows Pi's Markdown rendering setting. **terminal-support** adapts images, links and activity to Otty. Closing the pane on quit requires `PHI_OTTY_CLOSE_ON_QUIT=1`.

## External services and desktop access

- **web** sends searches to Exa and may fall back to DuckDuckGo. Fetches contact the requested site and follow redirects. `PHI_WEB_READER=1` permits sending eligible URLs to Jina Reader; do not use it for sensitive links. `PHI_WEB_CLONE=1` permits shallow GitHub clones into temporary directories. Inspect and remove those directories yourself. External services have their own terms.
- **btw** sends a fork of the conversation to the selected model when enabled with `PHI_BTW_ENABLE=1`. Ctrl-S saves notes to `btw-notes.md`. **image-gen** uses the Codex CLI when enabled with `PHI_IMAGE_ENABLE=1`. It sends the prompt and input images and saves outputs locally. These features can use paid quota.
- **computer** is for a trusted interactive macOS session. It needs a [separately verified helper](plugins/computer/helper/README.md) and OS permissions. Scripts run as JavaScript in the Pi process, **not in a sandbox**. Review each script before approving it. Action prompts are additional checks, not a security boundary. The tool can read screen content and control apps, including signed-in windows.

## Provider and account activation

The provider extensions are off by default. In the agent directory, create `extensions/account/activation.json` with only the switches you want, for example:

```json
{"codex": true}
```

Load **phi-codex** for that switch or **phi-anthropic** for `"anthropic": true`. They use Pi's native subscription providers with separate IDs. Sign in to the corresponding alias in Pi. They do not register a fallback to a paid API key. Use only providers and accounts you are authorized to use.

**account** is separate. Full activation requires all four JSON booleans `account`, `anthropic`, `codex` and `google` set to true. It enables local turn counts, account inventory, and usage checks for all three families. It may read configured CLI profiles, the macOS keychain and Google CLI status. `/account` displays local login details. Full activation changes the Codex alias to use configured CLI accounts from `extensions/account/config.json` instead of Pi OAuth. Requests and quota checks may refresh those credentials on disk. Use separate authorized directories and pin each login by email. Never commit account files, tokens or state.

With full activation and `PHI_ROLE_MODELS_ENABLE=1`, Auto can route eligible configured Codex accounts and an installed Antigravity provider. It does not route native Anthropic subscriptions. It can retry a failed request before visible output. Virtual routing does not apply a physical model's session context cap. Use a physical model if the cap is required.
