# Fact-check record: develop/reference/command-line/repository-layout.md

Lines are current at commit `5ebf1c80` (branch phase-31-write-the-docs). Paths are under `packages/cli/src` unless they start with `apps/`, `packages/`, `examples/` or `docs/`. Written by the writer. Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The five keys of volvel.yaml and the error for another key. | `packages/manifest/src/files.ts:694-726`; run: `volvel.yaml: has keys other than ...: flavor.` | second agent, 2026-11-23 (writer: writer, run on the instance 2026-11-23) | holds as run |
| `roots`, `ignore`, `docs` are folder lists; `entry`, `resources` one path inside the repository, no `..`. | `files.ts:727-756`; run (`../up`) | second agent, 2026-11-23 (writer: writer, run on the instance 2026-11-23) | holds as run |
| Defaults: `src/index.ts`, `platform`, `platform/docs`; a flag wins. | `cli/build.ts:219-229`; `files.ts:43-45` | second agent, 2026-11-23 (writer: writer, read from the code 2026-11-23 (not run)) | holds as read |
| `roots: [src]` makes `src/lending/items.table.yaml` the table `lending/items`; `docs: [handbook]` makes `support/refunds`; `ignore: [scratch]` is not read. | run: `table lending/items`, `doc support/refunds` | second agent, 2026-11-23 (writer: writer, run on the instance 2026-11-23) | holds as run |
| With `resources: console`, a `platform/` file is outside every folder. | run: `platform/cli-ideas.table.yaml: is outside every folder ...` | second agent, 2026-11-23 (writer: writer, run on the instance 2026-11-23) | holds as run |
| Never read: `node_modules`, `dist`, `build`, dot-folders, `ignore`; `ignore` does not apply to tenant files. | `files.ts:662-664,766-771`; `cli/access.ts:18` | second agent, 2026-11-23 (writer: writer, read from the code 2026-11-23 (not run)) | holds as read |
| File names `<path>.<kind>.yaml`; `.ts` pairs for script, connector, trigger_source. | `files.ts:97,441` | second agent, 2026-11-23 (writer: writer, read from the code 2026-11-23 (not run)) | holds as read |
| YAML keys: `schemaVersion` whole number from 1, `body` mapping, optional `key`, `path`, `title`. | `files.ts:536-558` | second agent, 2026-11-23 (writer: writer, read from the code 2026-11-23 (not run)) | holds as read |
| `.platform/` contents: `bundle.json`, `local.json`, `pulled.json`, `schemas/`, run scratch. | `cli/cli.ts:262-273`; `cli/local.ts:99-104`; `cli/pull.ts:27`; `cli/schemas.ts` | second agent, 2026-11-23 (writer: writer, read from the code 2026-11-23 (not run)) | holds as read |
| `volvel schemas` writes `.platform/schemas/<kind>.schema.json`, edits `.vscode/settings.json`, prints the JSON when it cannot. | `cli/cli.ts:275-297`; run: 24 kinds written | second agent, 2026-11-23 (writer: writer, run on the instance 2026-11-23) | holds as run |
| Git sync reads `volvel.yaml`; `resources` decides where it writes; `entry` is CLI only. | `apps/control-plane/src/kernel/git.ts:260-340`; decisions D65 | second agent, 2026-11-23 (writer: writer, read from the code 2026-11-23 (not run)) | holds as read |
| `tenant/` folder read by `volvel tenant`. | `packages/manifest/src/tenant.ts:18`; `cli/access.ts:25-45` | second agent, 2026-11-23 (writer: writer, read from the code 2026-11-23 (not run)) | holds as read |
| App file names: one leading `_` or `.` then a letter or digit. | `docs/contracts/bundle.md:23` | second agent, 2026-11-23 (writer: writer, read from the code 2026-11-23 (not run)) | holds as read |
| Pages: `<path>.md` under a docs root. | `files.ts:43-60` | second agent, 2026-11-23 (writer: writer, read from the code 2026-11-23 (not run)) | holds as read |
| A page needs a title between two lines of `---` or the build fails (added). `volvel.yaml` with `roots`/`docs`/`ignore` as in the page lists `lending/items` and `support/refunds`; a bad key, `..` in `entry`, and a file outside the root give the quoted texts (the last names the roots, here `other`: corrected). | `packages/manifest/src/files.ts:583`; run | second agent, 2026-11-23, run | corrected, holds |

## Phase 34, A7 (YAML first), 2026-11-24

Commit `d619bfbd` plus the working tree. Written by the A7 writer; second agent checked 2026-11-24 (a7r). Run on the throwaway instance of lane a7 (http://localhost:8712, Fernhill seeded).

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `platform/` is the console's folder, `volvel-env.d.ts` in `.platform/`, `volvel.yaml` written by convert. | `packages/cli/src/types.ts`; `convert.ts:1035`; run | writer, 2026-11-24 | holds as run |

### Second check (a7r), 2026-11-24, second agent

Lane a7r build (a7 merged), throwaway instance http://localhost:8722 (database a7r34, Fernhill seeded), lane CLI `packages/cli/dist/bin.js`. `pnpm docs:check` passes. The `volvel.yaml` keys, and the `platform/` default for `volvel convert`, as the other runs showed (`Resources go to platform/, which this repository already has.`). Not run: every row of the tables.

## Models, and the starter (0.10, issue #410), 2026-12-04

Commit `6c27126c` with the working tree of the docs lane. Written by the writer, from the code and a run on the walk instance (http://localhost:8410). Checked by a second agent on 2026-12-04, against the code. Paths are under `packages/` unless said.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A model's file is `<path>.model.yaml`; its path is the table's; its folder is the pipeline; its SQL is a `sql:` block so a problem names the line, and a file with the SQL written another way fails the build. | `manifest/src/kinds.ts:1708-1722`; `sql/src/models.ts:96,128`; `manifest/src/files.ts:164-190,709-713`; run (`10:12` in a build refusal) | second agent, 2026-12-04 | corrected: the page did not say that another form of `sql` fails the build; it now does |
| A model has no `.ts` beside it (only script, connector and trigger source pair with one). | `manifest/src/files.ts:100,266,282,699` (`CODE_KINDS` is script, connector and trigger source; `model` is not in it) | second agent, 2026-12-04 | holds |
| `volvel init` writes `scripts/hello.ts`, `volvel.yaml` with `entry: scripts/hello.ts` and `resources: resources`, `package.json` with `@volvel/sdk` `^0.9.1`, a `tsconfig.json` including `scripts` and `.platform/*.d.ts`, and a `.gitignore` of `node_modules/` and `.platform/`. | `cli/src/local.ts:213-272`; run (`volvel init dm`) | second agent, 2026-12-04 | holds |
| The example tree lists `revenue/daily_by_clinic.model.yaml` under `platform/`. | `examples/fernhill/platform/revenue/` | second agent, 2026-12-04 | holds |
| `volvel.yaml` keys `entry` and `resources` set the entry file and the console's folder; defaults `src/index.ts` and `platform`. | `cli/src/build.ts:257-264` | second agent, 2026-12-04 | holds |
| The starter's `tsconfig.json` includes `scripts` and `.platform/*.d.ts`; its `package.json` asks `@volvel/sdk` at `^0.9.1`. | `cli/src/local.ts:213,224-244` | second agent, 2026-12-04 | holds |

## Edits for #686

Lines are current at commit `7be4f4d5` plus the working tree of the #686 docs pass, 2026-12-10. Paths are under `apps/console/src` unless they start `packages/` or `apps/`. Checked against the code by the writer, and against the walk instance (Fernhill's sandbox, http://localhost:8686, 1440 px, light) where the claim says walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The models in a folder are a pipeline; an optional `<folder>/pipeline.yaml` says what it is for; `<path>.pipeline.yaml` is refused; a folder with only that file is refused | `packages/manifest/src/files.ts:55-59`; `packages/manifest/src/bundle-check.ts:652` | writer (#686), 2026-12-10 | holds; ran `volvel build` |


## #768: folders and Fernhill's sub-pipeline

Lines are current at `origin/main` `6962e2cf` plus the working tree of #768, 2026-12-13. Paths are under `apps/console/src` unless they start `packages/`, `apps/` or `examples/`. Checked against the code by the writer, and on a throwaway instance (http://localhost:8768) seeded by `examples/fernhill/setup/setup.mjs` from this branch, where the claim says walked or ran. A second agent has not yet checked this section. Rows above that say `pipeline.yaml` are replaced by these.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A folder of models in a pipeline's folder is a sub-pipeline | `apps/control-plane/src/kernel/pipelines.ts:314-331` (`pipelineModels`); `apps/control-plane/src/sub-pipelines.test.ts`; decision 0031 §7 | writer (#768), 2026-12-13 | holds |
| A folder's file is `<folder>/folder.yaml`, path `<folder>/folder`, for a folder of any kind; `<path>.folder.yaml` is refused; a folder with only that file is refused; one at the top of `platform/` is refused | `packages/manifest/src/files.ts:78-83,141,146`; `packages/manifest/src/bundle-check.ts:655` | writer (#768), 2026-12-13 | holds; ran `volvel build` |
| A folder of pages has its `folder.yaml` beside its pages | `examples/fernhill/platform/docs/handbook/folder.yaml`; decision 0031 §3 | writer (#768), 2026-12-13 | holds |
| The link `models-in-detail#a-pipelines-folder-file` names the renamed heading | `packages/docs/content/develop/reference/pipelines/models-in-detail.md` ("A pipeline's folder file") | writer (#768), 2026-12-13 | holds; `pnpm docs:check` |
