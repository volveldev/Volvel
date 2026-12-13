# Fact-check record: start/explanation/concepts.md

Lines are current at commit `5ebf1c80` (branch phase-31-write-the-docs). Paths are under `apps/console/src` unless they start with `apps/control-plane`. Written by the writer; "Checked by" is for the second agent. "run" means seen on the throwaway instance, 2026-11-24, 1440 px, light, as Maya Brooks (member) or the operator admin where said.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| An operator makes tenants, sees the Instance screens, and can pause every trigger. | `apps/control-plane/src/routes/tenants.ts:246`; `nav.ts:224`; `screens/Overview.tsx:430-445` | writer | holds |
| An operator enters a tenant by being a member or by an access grant with a reason that ends and is visible to admins. | `screens/Tenant.tsx:122-130,285-295` | writer | holds |
| Nobody makes their own account. | `kernel/auth.ts:38,86` (`disableSignUp`) | writer | holds |
| No MFA or passkeys. | grep of `apps/console/src` and `kernel/auth.ts` | writer | holds |
| Dev and production kinds; production changes by deploy or promotion. | `kernel/authoring.ts:75-130` | writer | holds |
| A draft is saved and not live until deployed; deploy produces a numbered version. | `kernel/authoring.ts:78`; `routes/summary.ts:228` | writer | holds |
| Promotion sends the same bundle to the linked workspace. | `kernel/execution/deploy.ts` (`promotedFrom`); `routes/summary.ts` (same by digest) | writer | holds |
| Triggers: schedule, webhook, form, event, poll. | `screens/Overview.tsx:35-41` (icons: schedule, webhook, event, form, manual) | writer | the word "poll" comes from the style guide's definition; "manual" is also a kind in the console |
| Roles are sets of permissions; a binding grants a role at a tenant, workspace or resource. | `kit/Can.tsx:20-50` | writer | holds |
| Term ids kept: tenant, workspace, dev-workspace, production-workspace, resource, deploy, draft, promotion, bundle, run, binding, member, end-user. | the file's frontmatter | writer | holds |

## Second check

Checked by: second agent, 2026-11-23. Re-read: sign-up is off (`kernel/auth.ts:85`, `disableSignUp`); the operator's grant (no membership: "You have no access to this tenant", the form with **Reason**, **Access level** and **Duration**; run as the operator on a tenant of my own); a trigger is a schedule, webhook, form, event or poll (`routes/authoring.ts:88`; `routes/execution.ts:267`); no multi-factor or passkey code in `kernel/auth.ts` or the console (grep); the term texts against the pages that explain them. No correction.

## Models, derived tables, pipelines and inputs (0.10, issue #410), 2026-12-04

Commit `6c27126c` with the working tree of the docs lane. Written by the writer, from the code; checked by a second agent on 2026-12-04. Paths are under `apps/control-plane/src` unless they start with `packages/`.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A model is one SELECT over the workspace's tables and how its rows are written: replace all, add, or add and change on a key. | `packages/manifest/src/kinds.ts:1708-1750` | second agent, 2026-12-04 | holds |
| The table a model builds is at the model's path. The tables the SELECT reads are its inputs; one may be another model's derived table. | `packages/manifest/src/kinds.ts:1708-1722`; `kernel/data/derived.ts:195-232`; `packages/sql/src/models.ts:228-236` | second agent, 2026-12-04 | holds |
| A derived table is read like any table; a person, the API, a script or an app writing its rows is refused. | `kernel/data/rows.ts:48-58`; `.changeset/pipelines-399.md` | second agent, 2026-12-04 | holds |
| A folder of models is a pipeline; each model runs after the models whose tables it reads. | `packages/sql/src/models.ts:96`; `kernel/pipelines.ts:79-122` | second agent, 2026-12-04 | holds |
| A model runs on a schedule, when an input has changed and been quiet, or when someone runs it from the console, the CLI or the API. | `packages/manifest/src/kinds.ts:1776-1836`; `routes/pipelines.ts:257-312`; `.changeset/pipelines-401.md` | second agent, 2026-12-04 | holds |
| A run that fails its tests keeps the table's rows. | `kernel/data/model-run.ts:631-721`; run (tests failed, table read) | second agent, 2026-12-04 | holds as run |
| A model is a resource, a draft until deployed, written in the console or kept as `<path>.model.yaml`. | `.changeset/pipelines-398.md`; `.changeset/pipelines-403.md` | second agent, 2026-12-04 | holds |
| Term ids added: `volvel-model`, `volvel-derived-table`, `volvel-pipeline`, `volvel-model-input`. None is in `names.lock`, which lists the ids a release has had; the other `volvel-` ids of this page are not in it either. | `packages/docs/names.lock`; the page's frontmatter | second agent, 2026-12-04 | holds |
| The `volvel-model-input` short text called an input "a custom table"; the style guide says "table". It now reads "A table a model's SELECT reads, either a table or another model's derived table." | `packages/docs/records/style-guide.md` section 2 | second agent, 2026-12-04 | corrected |

## The 0.11.0 edits of #532 (80398e30)

Checked by the writer on 2026-12-06. No second agent: the owner asked that this build start no helpers.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A model's rows come from a SELECT, code run on a worker, or a data source's table read by a worker; it may keep each version of a row | `packages/manifest/src/kinds.ts:1674,1792` | writer, 2026-12-06 | holds |
| Removed: "A model is one SELECT over a workspace's tables", which 0.11 made false (POLISH-009) | — | writer, 2026-12-06 | corrected |

## Edits for #686

Lines are current at commit `7be4f4d5` plus the working tree of the #686 docs pass, 2026-12-10. Paths are under `apps/console/src` unless they start `packages/` or `apps/`. Checked against the code by the writer, and against the walk instance (Fernhill's sandbox, http://localhost:8686, 1440 px, light) where the claim says walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The glossary term `volvel-pipeline`: the models of one repository folder, with an optional `pipeline.yaml` that says what they do together; each model runs after the models whose tables it reads | `packages/manifest/src/kinds.ts:2298`; `packages/sql/src/models.ts:96` | writer (#686), 2026-12-10 | holds |


## #768: folders and Fernhill's sub-pipeline

Lines are current at `origin/main` `6962e2cf` plus the working tree of #768, 2026-12-13. Paths are under `apps/console/src` unless they start `packages/`, `apps/` or `examples/`. Checked against the code by the writer, and on a throwaway instance (http://localhost:8768) seeded by `examples/fernhill/setup/setup.mjs` from this branch, where the claim says walked or ran. A second agent has not yet checked this section. Rows above that say `pipeline.yaml` are replaced by these.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The term `volvel-folder` (added): a part of a resource's path, `inventory/reorder` is in `inventory`; an optional folder.yaml gives a title, a description, an icon and an order | `packages/manifest/src/kinds.ts:2302`; decision 0031 §1, §3 | writer (#768), 2026-12-13 | holds. The id is new, and not in `names.lock` |
| The term `volvel-pipeline` (changed): a folder that holds models, directly or in a folder under it; a folder of models inside it is a sub-pipeline, run with it | `apps/control-plane/src/kernel/pipelines.ts:314-331` (`pipelineModels`); `apps/control-plane/src/sub-pipelines.test.ts`; decision 0031 §7 | writer (#768), 2026-12-13 | holds; ran (the seed's run of `revenue` ran 4 models) |
| One folder holds resources of every kind | `apps/control-plane/src/folders.test.ts` (Fernhill's inventory: a flow, an event, a schedule, a variable and six scripts) | writer (#768), 2026-12-13 | holds; walked (`GET …/folders` on 8768) |
| A pipeline's `folder.yaml` says what the models do together | `pipelines/PipelinePage.tsx:2127`; `apps/control-plane/src/routes/pipelines.ts` (`pipelines[].description`) | writer (#768), 2026-12-13 | holds; walked |
