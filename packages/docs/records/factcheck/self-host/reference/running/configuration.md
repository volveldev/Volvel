# Fact-check: self-host/reference/running/configuration.md

Written at commit `14f7d5b9`. Lines are those of that commit. Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Required variables and the 12-character, 32-character rules. | `config.ts:122,203-230,296` | writer, 2026-11-23 | holds |
| Compose passes all but five; empty reads as unset. | `compose-vars.test.ts`; run (blank values accepted by the control plane) | writer, 2026-11-23 | holds |
| Groups as in the generated settings reference. | `packages/docs/generated/self-host/reference/settings.md` headings | writer, 2026-11-23 | holds |
| Standalone worker and worker host flags. | `packages/worker/src/bin.ts`, `host-bin.ts` | writer, 2026-11-23 | holds |

## Second check (2026-11-23)

Every claim read against the code and matched; commands and messages were also run in the drill (see the run log).

## Decision 0008 (apps isolation), 2026-11-28

The page was changed for decision 0008 (`docs/adr/0008-apps-written-as-code-are-sandboxed.md`). Lines are those of the working tree of branch `feat/apps-isolation`, before its commit. Read in code, not run.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `APPS_URL` is optional; `APPS_ON_CONSOLE_ADDRESS` is not a setting. | `apps/control-plane/src/config-vars.ts`; `pnpm docs:generate` output | writer, read in code, not run, 2026-11-28 | holds |

## The assistant's provider hosts and the kill switch (#270), 2026-12-02

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| ASSISTANT_OFF is the instance kill switch: true turns the assistant off for every tenant | apps/control-plane/src/config.ts:375; apps/control-plane/src/routes/tenants.ts:75 | writer, code, 2026-12-02 | holds |
| Tenant powers turns it off for one tenant | apps/console/src/screens/TenantPowers.tsx:54 | writer, code, 2026-12-02 | holds |
| The control plane calls api.anthropic.com, api.openai.com and generativelanguage.googleapis.com for a tenant that chose that provider, with the tenant's key, through the egress guard | docs/adr/0010-the-assistant-acts-as-the-person.md section 6; .changeset/assistant-anthropic.md; .changeset/assistant-openai.md:13; .changeset/assistant-gemini.md | writer, code, 2026-12-02 | holds |
| A provider key or base address in the instance's environment is never read | .changeset/assistant-anthropic.md; .changeset/assistant-openai.md:13; .changeset/assistant-gemini.md | writer, code, 2026-12-02 | holds |
| Testing a key sends it to its own provider; no conversation is sent while the assistant is off | packages/docs/content/administer/reference/screens/assistant.md; apps/control-plane/src/config.ts:128 | writer, code, 2026-12-02 | holds |


## The worker's own image (#596), 2026-12-07

Lines are those of the working tree of the branch, before its commit.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `deploy/worker/compose.yaml` runs `volvel/worker`, reads `VOLVEL_URL` (required), `VOLVEL_VERSION` (the tag; the release's own when empty), `VOLVEL_WORKER_CONCURRENCY`, `VOLVEL_WORKER_IDLE_EXIT`, and `./worker-token`; no `VOLVEL_IMAGE`. | `deploy/worker/compose.yaml`; `scripts/release-version.mjs` (writes the default) | writer, code, 2026-12-07 | holds |
