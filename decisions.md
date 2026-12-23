# Decisions

## 2026-12-23: test the next Pi version before switching hosts

- **Decision:** Accept the two tested Pi versions, 1.10.0 and 1.11.0, and lock the standalone checkout to 1.11.0.
- **Why:** A host can test the extensions before upgrading without changing its own Pi installation. The previous host version remains usable for rollback.
- **Cost:** Each new Pi version needs a compatibility check. A successful standalone test does not verify a host's private integrations.

## 2026-12-23: bind the required test to the repository, not the name

- **Decision:** Require an up-to-date pull request and the GitHub Actions `test` check on main. Use native auto-merge when requested. Run CI only for this public repository ID.
- **Why:** A rename should keep running the test. A different repository at the former name must not inherit the check by matching that name.
- **Cost:** A fork or new repository needs its own CI configuration. After a rename, verify the required job actually ran rather than relying on a skipped result.

## 2026-12-23: let Pi own model changes and compaction

- **Decision:** Use Pi's model and thinking setters, session events and native compaction. Apply a cap to a copy of the current physical model, not the shared catalog.
- **Why:** A per-model static override is already available in Pi. A session-wide default and exceptions should not edit a user's native configuration. The same window must drive reporting and actual threshold checks.
- **Cost:** Selecting a copy records a model change. Registry refreshes and same-ID changes can require another input to reapply the cap. Virtual routing needs support from the physical model provider or host.

## 2026-12-23: follow roles only by request

- **Decision:** Keep Pi's model picker and effort controls. Separate editing an ordered list, selecting it once and following it across inputs. Use only local availability observations and models in scope.
- **Why:** Sharing a role file should not silently switch someone's active model. Editing a list must not initiate a test request or require credentials for a specific service.
- **Cost:** Other sessions see updates at safe boundaries, not by background polling. A model becoming unavailable during inference is not a reason to resend a prompt.

## 2026-12-23: use native dialogs and session storage

- **Decision:** Keep the whole plan in successful tool results on the current branch. Use Pi’s select and input dialogs for single questions and group review.
- **Why:** The todo example tracks individual actions, not a dependency-aware plan. The question examples draw their own controls. A single tool can collect answers with native controls and never return partial choices on cancellation.
- **Cost:** Plans follow session history. Question prompts require an interactive terminal. There is no remote reply service or automatic choice.

## 2026-12-23: load each extension by path

- **Decision:** Keep an inventory of entrypoints separate from Pi's startup list. Load extensions with `-e`. Use Pi's native provider factories for subscription aliases.
- **Why:** Loading a renderer should not grant a desktop tool, index conversations, start a workflow or require a subagent allowlist. Credentials and agent definitions belong to the selected profile.
- **Cost:** A host must choose its own modules, supply services and explicitly enable account routing. Pi SDK upgrades require checking the provider paths and running the combined loader test.
