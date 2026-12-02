# Fact-check: self-host/reference/running/troubleshooting.md

Written at commit `14f7d5b9`. Lines are those of that commit. Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Each message as quoted. | `packages/db/src/errors.ts`, `config.ts`, `host.ts:148,179,331`, `host-bin.ts:51,59,78`, run output | writer, 2026-11-23 | holds |
| 429 on the 21st sign-in a minute. | `proxy-trust.test.ts:50-51` | writer, 2026-11-23 | holds |
| 422 `too_slow`, 503 after 5 s. | `rows.ts`, `database.ts:12` | writer, 2026-11-23 | holds |

## Second check (2026-11-23)

Every claim read against the code and matched; commands and messages were also run in the drill (see the run log).

## Decision 0008 (apps isolation), 2026-11-28

The page was changed for decision 0008 (`docs/adr/0008-apps-written-as-code-are-sandboxed.md`). Lines are those of the working tree of branch `feat/apps-isolation`, before its commit. Read in code, not run.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `APPS_ON_CONSOLE_ADDRESS` is no longer read. | `git grep APPS_ON_CONSOLE_ADDRESS` finds it in no source file of `apps/` or `packages/` | writer, read in code, not run, 2026-11-28 | holds |
| A sandboxed page has no browser storage. | `packages/manifest/src/app-policy.ts` (`CODE_APP_SANDBOX`) | writer, read in code, not run, 2026-11-28 | holds |

## Worker host proved (#29), 2026-11-28

Lines are those of the working tree of the branch, before its commit.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The four log messages: firewall rules could not be loaded; a worker's user could not be emptied; a worker left processes or files behind; the control plane's name gives no address yet. | `deploy/image/volvel-worker-host:139,170`; `packages/worker/src/host.ts:316,324` | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |

## Provider errors in the log (#357), 2026-12-02

Lines are those of the working tree of branch `feat/357-provider-error-log`, before its commit. Read in code and run in unit tests, not on an instance.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| "The provider answered with an error" at warn, with the provider, `tenantId`, `conversationId`, `status`, `errorType` and `error` | `packages/assistant/src/convert.ts:218`, `packages/assistant/src/errors.ts:173`, `apps/control-plane/src/kernel/assistant.ts:115`; `apps/control-plane/src/kernel/assistant-anthropic.test.ts` | builder, code and unit test, 2026-12-02 | holds |
| The key, the request and the person's words are never in it | `packages/assistant/src/errors.ts:173`; `packages/assistant/src/anthropic.test.ts` ("the key, the request and the person's words never reach the log") | builder, code and unit test, 2026-12-02 | holds |
| The person's words are unchanged | `packages/assistant/src/errors.ts` (`errorWords`, unchanged) | builder, code and unit test, 2026-12-02 | holds |
| A tool's lost schema is logged once a reply, in the two messages quoted | `packages/assistant/src/schema.ts:112`, `:120`, `packages/assistant/src/convert.ts:385`; one adapter per reply in `apps/control-plane/src/routes/assistant-replies.ts` | builder, code and unit test, 2026-12-02 | holds |
