# Decision 0031: folders organize a workspace, and `folder.yaml` names them

Status: **proposed**. The owner decided open decisions 1, 2, 3, 4 and 6 on 2026-12-12 (see the end). Decision 5 is taken as recommended, and it is the owner's to change.
Date: 2026-12-12.
Prompted by: the owner's decisions of 2026-12-12 for 0.13.0 (milestone "v0.13.0: workspace folders").
Amends: decision 0027 (a pipeline is a folder of models and an optional `pipeline.yaml`), all of it but point 4. Decision 0028 (pipeline views are fixed layouts), section 3. The rule that the console does not rename a resource defined in the repository's code (`cannotRename`, `apps/console/src/screens/ResourceIdentity.tsx:31-40`), for a move of a folder.
Builds on: decisions 0002 (a resource's key, path and title), 0014 (the runner of models) and 0015 (the pipeline graph).

## Summary

A resource's path is its identity, its address and its place in a folder (decision 0002). Until 0.13 only two kinds of folder had a name and an order. A folder of models had its `pipeline.yaml` (decision 0027). A folder of documentation pages had the front matter of its `index.md`. Every other folder was a part of a path and nothing more. The console showed flat lists by kind, so a person in the console and a developer in the repository did not see the same workspace.

The owner decided on 2026-12-12 that folders organize nearly every resource, in the console as in the repository. This record says how.

1. **A folder is a part of a path.** `inventory/reorder` is in the folder `inventory`. A folder is there because something is in it. A resource at the top of the workspace is in no folder, and nothing moves it into one.
2. **One tree for the workspace, across kinds.** Fernhill's `inventory/` holds a flow, an event, a schedule, a variable and six scripts. That is one folder. Each kind's screen shows the same tree, filtered to its kind.
3. **`folder.yaml` names a folder.** It is optional. It holds a title, a description, an icon and an order. It is a resource of the new kind `folder`. It has a draft, a review, a deploy, a pull, git sync, a clone, a promotion and an export like every other resource (decision 0027, point 4).
4. **A folder file's resource path is `<folder>/folder`.** The path of a resource is unique across kinds (`packages/db/migrations/0004_resources.sql:14`, `bundle-check.ts:248-253`). The folder's own path is often taken: Fernhill has the table `inventory` beside the folder `inventory/`. So the folder file is named for what it is, and its path ends in `folder`.
5. **`folder.yaml` replaces `pipeline.yaml`.** A `pipeline.yaml` is accepted for one minor release with a warning, and `volvel upgrade` rewrites it. Settings that belong only to a pipeline go later under a `pipeline:` section of `folder.yaml`, under the rules of decision 0027 for what is added later.
6. **Documentation uses the same file.** A docs folder's title, description, icon and `pages:` move from its `index.md` into `folder.yaml`, where `pages:` becomes `order:`. `index.md` stays an ordinary page: the folder's landing page.
7. **A folder of models inside a pipeline is a sub-pipeline.** A run of a pipeline runs its sub-pipelines too, and a pause holds them too. The order of the models in a run comes from lineage alone.
8. **Moving a folder moves everything in it**, of every kind, in one batch of drafts and one deploy. Each resource keeps its key, and each old path becomes an alias. A resource that the repository's TypeScript defines moves too, and the review lists what a developer changes in the code.
9. **The folder page is All resources, made folder-first.** It has an address for each folder. No navigation entry is added.
10. **Folder titles are shown and found** by search, the command palette, the breadcrumbs and the assistant, with the path beside each title in a monospaced font.

## Context

| Fact | Evidence |
| --- | --- |
| A resource's path is unique across kinds, in the registry and in a bundle | `packages/db/migrations/0004_resources.sql:14`; `checkBundleManifests`, `packages/manifest/src/bundle-check.ts:248-253` |
| Fernhill has resources at a folder's own path: the tables `inventory`, `appointments`, `invoices` and `registrations`, the data sources `lab` and `vetsupply`, and the docs app `handbook` | `examples/fernhill/platform/`: `inventory.table.yaml` beside `inventory/`, `lab.data_source.yaml` beside `lab/`, `handbook.app.yaml` beside `docs/handbook/` |
| The file names of each kind are said in one place | `resourceFileName`, `resourceOfFile`, `fileOf` and `movedFile` in `packages/manifest/src/files.ts:385`, `:423`, `:448`, `:466` |
| A pipeline's file is a special case of those names, and a `pipeline.yaml` at the top of a folder of resources is refused | `PIPELINE_KIND`, `PIPELINE_FILE`, `pipelineFolder`, `topPipeline`, `files.ts:40-59`; `parseRepositoryFiles`, `files.ts:1059-1066` |
| A page of documentation is named for its place under a docs root, not as `<path>.<kind>.yaml` | `DOC_KIND` and `docsRoots`, `files.ts:34`, `:71` |
| A `pipeline.yaml` with no models in its folder is refused | `bundle-check.ts:642-655` |
| A pipeline's description is the only thing its file holds | `pipelineKind`, `packages/manifest/src/kinds.ts:2292-2309` |
| A pause of a folder already holds the models in every folder under it | `coveredBy`, `apps/control-plane/src/kernel/pipelines.ts:281`; `pausable`, `routes/pipelines.ts:1630-1637` |
| A run of a pipeline runs only the models directly in its folder | `pipelineModels`, `kernel/pipelines.ts:287-302` |
| The assistant's words for a run of a pipeline already count the models of every folder under it, so they disagree with what runs | `apps/control-plane/src/kernel/tools/run-models.ts:77-80` |
| A start is one `pipeline_run` with one `model_run` for each model, and a model run waits for the models it reads in the same run | `kernel/pipelines.ts:33-37`; decision 0014 |
| A retry of a pipeline's run runs the models the folder holds at the time of the retry | `kernel/pipelines.ts:1218` |
| A rename carries what is kept by a resource's path, listed once | `PATH_STATE` and `PATH_EXEMPT`, `kernel/rename.ts:32-97` |
| A folder that the assistant can run without asking is kept by its path, and a rename does not move it | `assistant_unasked_folder`, `packages/db/migrations/0124_assistant_unasked_folder.sql`; `rename.ts:93-94` |
| An old path answers for 90 days | `ALIAS_DAYS`, `kernel/resolve.ts:4` |
| Many drafts are saved and moved in one request, at most 500 | `POST …/drafts/batch`, `routes/authoring.ts:709-747` |
| The console does not rename a resource that the repository's code defines | `cannotRename`, `ResourceIdentity.tsx:31-40` |
| `volvel upgrade` rewrites files and lists, by file and line, what in TypeScript a person changes | `packages/cli/src/upgrade.ts:1-60` |
| A model's SQL names a table by its path, and the parser gives the line and column of each table it reads | `"vetbase/visits"` in `examples/fernhill/platform/vetbase/daily_visits.model.yaml`; `TableRead`, `packages/sql/src/parse.ts:47` |
| A docs folder takes its title, icon and order from its `index.md` | `set.ts:21-23`, `:358-380`, `orderOf` in `ops.ts:108-113` and `:263`, `checkPageAmong` in `among.ts:63-82`, all in `packages/docs-engine/src/` |
| A page's front matter needs a title | `FRONTMATTER_SCHEMA`, `packages/docs-engine/src/schema.ts:178` |
| Volvel's own documentation has 116 `index.md` files with `pages:`, and 45 of them have `icon:`. The generators write `pages:` too | `packages/docs/content`; `packages/docs/generators/lists.mjs:206`, `:358`, `sdk.mjs:142`, `reference.mjs:284` |
| Volvel's own docs read every file that is not Markdown as a picture | `packages/docs/load.mjs:46-50` |
| All resources is a flat list of every deployed resource, with a filter by kind | `nav.ts:138`; `screens/Tenant.tsx:1006-1090` |
| The console has one keyboard tree, used by the documentation | `Tree`, `packages/ui/src/Tree.tsx:63`; `screens/docs/Docs.tsx` |
| Search shows a resource by its path, and the palette ranks with the shared fuzzy match | `routes/search.ts:285`; `kit/CommandPalette.tsx:462`; `@volvel/markup/fuzzy` (#733) |
| The breadcrumb shows the section and the open object, nothing between | `Crumbs`, `apps/console/src/Shell.tsx:477` |
| The assistant is told never to call a pipeline a folder | `kernel/assistant/system.ts:90` |
| The palette keeps recent items of a fixed list of kinds | `member_recent_item_kind_check`, `packages/db/migrations/0095_t3_account_recent_kinds.sql` |

## Decision

### 1. What a folder is

- A folder is every path that a resource's path starts with. The resource `inventory/reorder` is in the folder `inventory`. The page `handbook/front-desk/booking` is in `handbook/front-desk`, which is in `handbook`.
- A folder exists while a resource is in it, or in a folder under it. A folder file is not enough.
- The top of the workspace is not a folder. It has no file, no title and no order. Its resources are shown at the top, and nothing asks to move them.
- Every workspace kind is in the tree, documentation pages included. A page's path comes from its place under a docs root (`docs/<path>.md`), so the docs folder `handbook` and the folder of the app `handbook`'s other resources are one folder. Tenant resources (decision 0002, section 3) and the platform's `core/` nodes are not in the tree.

### 2. The file

```yaml
# platform/inventory/folder.yaml
schemaVersion: 1
title: Inventory
body:
  description: Stock levels at each clinic, and the orders that refill them.
  icon: package
  order: [reorder, low, half-hourly]
```

- `title` is the envelope's title (`named.title`, `packages/manifest/src/envelope.ts:27`), as on every kind. People read it in place of the path.
- `description`, `icon` and `order` are the body. The kind's schema has `additionalProperties: false`, so one validator refuses an unknown key in the CLI and in the deploy, in the same words (decision 0027, point 3).
- `icon` takes the same names as a docs folder's `icon` today (`schema.ts:63-67`).
- `order` lists names in the folder: a sub-folder by its name, an item by the last part of its path. What the list leaves out comes after it, by title, then by name. The folder page orders its sub-folders by the list, and the items inside each kind's group by the list. A name that is a sub-folder and an item, such as `inventory` beside `inventory/`, places both, each in its own section. The docs tree uses the list as `pages:` was used.
- A later key that belongs only to a pipeline goes under `pipeline:` in the body. It is added under the rules of decision 0027 ("What may be added to the file later, and how"). Nothing is in `pipeline:` in 0.13.

### 3. Its name and its path

- The file is `<folder>/folder.yaml`. Its resource path is `<folder>/folder`, and its key is that path unless the file says another (decision 0002).
- `resourceFileName("folder", "inventory/folder")` is `inventory/folder.yaml`. `resourceOfFile`, `fileOf` and `movedFile` say the inverse. These four functions stay the one place that names files (decision 0027, point 6). `pipelineFolder` and its special cases go.
- `folder` as the last part of another resource's path is refused, in words: "`reports/folder` is the path of a folder's file. Give the query another name." The existing check for a path used twice finds it. The message is made to say this.
- A `folder.yaml` at the top of a resource folder or of a docs root is refused: the top is not a folder.
- A docs folder's file is kept beside its pages, under the docs root: `platform/docs/handbook/folder.yaml` is the folder `handbook`. A folder with no pages has its file at `<folder>/folder.yaml` in the resource folder. Both give the same resource path, so both at once are refused as a path used twice. The console writes a new file under the docs root when the folder holds only pages, else in the resource folder. A file that was found stays where it was found (`fileOf`). See open decision 5.
- The folder file is one of the kinds whose place follows where it was last deployed from (`KEPT_KINDS`, `kernel/execution/deploy.ts:1372`), as a pipeline's file is now (decision 0027, point 5).

### 4. What is refused, and when

- **A folder file over an empty folder is refused by the deploy and by the CLI's build**, in one check in `checkBundleManifests`: "inventory has a folder.yaml and nothing in it. Add something to the folder, or remove the file." A folder is empty when no resource other than a folder file is in it, at any depth.
- **A draft of a folder file is allowed over an empty folder.** **New folder** in the console makes one. The deploy check names it on its own row, and the Deploy screen's choice of every draft leaves it out and says why.
- A folder file says no `path` of its own. Its place is its path, as for a pipeline's file today (`files.ts:795-797`).

### 5. `pipeline.yaml` becomes `folder.yaml`

- **In a repository, for one minor release (0.13):** the CLI reads `vetbase/pipeline.yaml` as the folder file `vetbase/folder`, with a warning: "vetbase/pipeline.yaml is now vetbase/folder.yaml. Run volvel upgrade to rename it." A folder with both files is refused. From 0.14, a `pipeline.yaml` is refused with the same words.
- **`volvel upgrade`** renames each `pipeline.yaml` to `folder.yaml`, with the same body. It also moves a docs folder's front matter (section 6).
- **On the instance, for the three minor releases that bundles are kept working** (the versioning policy, #27): the deploy reads a manifest of kind `pipeline` at `vetbase` as a folder file at `vetbase/folder`. This covers a bundle from a 0.12 CLI, a rollback and a promotion of an older bundle. The resource of kind `pipeline` is removed, and the folder file is made. It holds only a description, so no history of value is lost, and the delete guard (decision 0002, section 5) does not stop it.
- **Drafts of kind `pipeline` become drafts of the folder file** in migration 0143, with their draft history.
- **Git sync and `volvel pull`** write `folder.yaml` from then on. The first push after the upgrade removes `pipeline.yaml` and adds `folder.yaml` in one commit.
- The console and the API say "pipeline" for a folder that runs, and "folder" for the file and the tree. `GET …/models/graph` and `…/models/status` keep `pipelines[]` with `description`, `file`, `keptIn` and `draft` (decision 0027, Consequences). The description and the title come from the folder file.

### 6. Documentation

- A docs folder's `title`, `description` and `icon` go into its `folder.yaml`. Its `pages:` becomes `order:`.
- `index.md` stays an ordinary page. It is the folder's landing page. A docs app still uses its top-level folder's `index` page as its home (`set.ts:21`).
- A page needs a title (`schema.ts:178`), so the move copies `title` and `description` into `folder.yaml` and keeps them on `index.md`. The folder file's title is what the tree, the navigation and the breadcrumbs show. See open decision 4.
- `@volvel/docs-engine` reads folder files. `buildDocSet` (`set.ts:358-380`) takes each folder's title, icon and order from its folder file. `checkPageAmong` (`among.ts:63-82`) checks `order` against the names in the folder. `orderOf` and the tree's operations (`ops.ts:108-113`, `:263`) write `order` into the folder file, not `pages:` into `index.md`. The engine is given folder files as resources, beside the pages (`ResourceLike`, `workspace.ts:17`).
- **For one minor release,** an `index.md` with `pages:` or `icon:` and no folder file still gives its folder an order and an icon, with a warning from the deploy and from `docs:check`. The console's docs tree writes `folder.yaml` and removes `pages:` and `icon:` from `index.md` in the same batch at the next change to the order.
- **Volvel's own documentation** moves in the same change. A codemod writes a `folder.yaml` beside each of the 116 `index.md` files in `packages/docs/content`. The generators write `folder.yaml` in place of `pages:`. `packages/docs/load.mjs` reads `folder.yaml` as a folder file, not as a picture.
- The console's docs screen keeps its own tree (`screens/docs/Docs.tsx`, `rowsOf` in `screens/docs/model.ts:205`). It names a folder by its folder file's title.

### 7. Pipelines inside pipelines

- **A folder is a pipeline when a model is in it, or in a folder under it.** Its own models are the models directly in its folder. Its sub-pipelines are the folders directly under it that are pipelines. A model at the top of the workspace is in no pipeline, as now (#687, settled default 9).
- **A run of a pipeline runs every deployed model in its folder and in every folder under it**, in one `pipeline_run`, with one `model_run` for each model (decision 0014). `pipelineModels` (`kernel/pipelines.ts:287`) takes the models whose path starts with `<pipeline>/`, not only those whose folder is the pipeline.
- **The order of a run is lineage, and nesting adds no order of its own.** A model run is queued once the models it reads in the same run have succeeded (`kernel/pipelines.ts:33-37`). A parent's model that reads a sub-pipeline's model runs after it. A sub-pipeline's model that reads a parent's model runs after that one. Models that read nothing of each other run side by side, up to the workspace's `model_runs_at_once`. The model graph has no cycles (the model kind refuses one, `kinds.ts:1806-1810`), so this order exists for every run.
- An example. `revenue` holds `daily_by_clinic` and `clinic_summary`, which reads it. A sub-pipeline `revenue/forecast` holds `next_month`, which reads `revenue/daily_by_clinic`. A run of `revenue` runs `daily_by_clinic` first, then `clinic_summary` and `forecast/next_month` side by side.
- **One run of a model at a time**, as now. A model already running in another run is waited for.
- **A failure blocks only what reads it**, in any pipeline of the run. A model that does not read it still runs.
- **A model outside the folder** that a model of the run reads is not run. Its table is read as it is, as now. With `downstream`, the models outside the folder that read the run's models run after them.
- **A pause cascades.** A pause of a folder already holds every model under it (`coveredBy`, `kernel/pipelines.ts:281`). A paused sub-pipeline's models are skipped in a run of its parent, and the run's check says so for each one. A sub-pipeline's own pause is a row of its own. Resuming the parent leaves it paused. The status answer says which folder holds a model: `pausedBy: "folder"` gains `pausedByFolder` with the folder's path.
- **The confirmation and the run record show everything that runs.** The run's check (`check: true`, `routes/pipelines.ts:640-700`) lists each model with its pipeline. The console's confirmation groups them by pipeline and sub-pipeline, with a count for each, and names the models that a pause skips. The run's page groups the model runs by pipeline, nested (`byFolder`, `pipelines/graph.ts`), with each group's title.
- **A retry runs what the pipeline holds at the time of the retry**, sub-pipelines included (`kernel/pipelines.ts:1218`). A retry of a run made before 0.13 therefore runs the sub-pipelines too. The changeset says so.
- **A parent's page shows a sub-pipeline as a group that opens.** This amends decision 0028, section 3, for sub-pipelines only. The group sits in the models' column at the place of its first model in run order. Closed, it shows the sub-pipeline's title, its number of models and its worst status, and its connections are the ones that cross its edge, merged. Opening it grows it in place over 200 ms, as a lane opens (decision 0028, section 1). Nothing above it moves. Under reduced motion it changes at once. The list view of the page shows the same groups as rows that open.
- **Lineage** keeps one lane for each pipeline that has models of its own (decision 0028, section 1). The lanes are in the order of the tree, and a sub-pipeline's lane is under its parent's, with the parent's title before its own.

No migration is needed for runs. `pipeline_run.pipeline` keeps the folder that was asked for (`packages/db/migrations/0140_pipeline_run_upstream.sql`).

### 8. Moving or renaming a folder

- **One request, one deploy.** `POST …/drafts/batch` saves one draft for each resource whose path starts with `<from>/`, of every kind, with its new path and its key kept. It also saves the folder files under it. The person then deploys them together. Promotion does the same renames in production, by key.
- **What is beside the folder stays.** The table `inventory` is not in the folder `inventory/`. The review says so before the move: "The table inventory is beside this folder, not in it. It keeps its path."
- **References are rewritten where the console can write them.** In the same batch, the move drafts each resource that names a moved path and that the console can write:
  - a field that names a resource by path, such as a flow step's `script`, a binding's `resource`, a trigger's target and a widget's table or query;
  - a table name in the SQL of a model or a query, at the line and column that the parser gives (`TableRead`, `packages/sql/src/parse.ts:47`);
  - a link in a documentation page, as the docs tree's move does today (`planMove`, `ops.ts:385`).
- **State kept by path moves.** Each resource's state moves as in a rename (`renamePathState`, `PATH_STATE`). A new list beside it, `FOLDER_STATE`, carries what is kept by a folder's path: a folder's pause (`trigger_pause` at the folder's path) and the folders the assistant can run without asking (`assistant_unasked_folder`). `PATH_EXEMPT`'s entry for `assistant_unasked_folder` is removed. A test fails when a column that holds a folder's path is in neither list.
- **Old paths answer.** Each moved resource's old path is an alias for 90 days (`ALIAS_DAYS`). The old folder page's address leads to the new one while an alias under it lasts.
- **A draft in the way stops the move.** A draft of another resource at a new path stops it, as for a rename (`rename.ts:177-189`). The review lists each one before the move.
- **At most 500 changes.** A move that needs more drafts than the batch takes (`routes/authoring.ts:747`) is refused with the number it needs.
- **The review comes first, and the deploy shows one move.** Before it saves anything, the console lists the resources by kind, the references it rewrites, and what it cannot rewrite (section 9). The deploy review shows one moved folder with its resources under it, each as a rename (decision 0002, section 5).

### 9. Resources that the repository's TypeScript defines

The owner decided that a folder moves when it holds resources defined in TypeScript. Fernhill's `inventory/` holds six scripts from `examples/fernhill/src/scripts.ts`, and its flow `inventory/reorder` names three of them.

- **Each one moves with the folder, and stays the repository's.** The move saves a draft that changes its path and nothing else. The deploy composes the repository's manifest at the new path, with its key, its code and its export as they were. Its `ownership` stays `code`.
- **The console cannot change TypeScript** (decision 0001, decision 0002). So the review lists, for each code-defined resource, the `path:` and the `key:` to write in the code: `path: "stock/check", key: "inventory/check"`.
- **`volvel pull` lists the lines.** After the move, `volvel pull` lists each TypeScript file and line that says a moved path, with what to write, as `volvel upgrade` lists approval edges (`upgrade.ts`). `volvel types` then turns each stale path that the code reaches through the generated types into a type error.
- **A repository deploy that moves it back is refused** until the code says the new path. See open decision 3.

### 10. The console

- **The folder page is All resources** (`nav.ts:138`). `…/resources` is the top of the workspace. `…/resources/f/<folder>` is a folder: the `f/` keeps it apart from `…/resources/new/…` and `…/resources/edit/…`, as `p/` does for a pipeline (decision 0028, section 6).
- The page shows, in this order:
  1. the breadcrumbs, by title;
  2. the folder's title, its path in a monospaced font, its icon and its description;
  3. its sub-folders, each with its title and how many resources it holds;
  4. its items, grouped by kind, each group with its kind's name and count.
- From the page, a person makes a folder, edits its title, description, icon and order, moves or renames it, and removes it.
- **Each kind's screen shows the tree filtered to its kind.** Build › Scripts, Flows and Pipelines, and the other screens of a kind, show one shared folder tree, built on `Tree` (`packages/ui/src/Tree.tsx:63`). A folder that holds nothing of that kind, at any depth, is not shown.
- **Pipelines** shows the tree of pipelines. A sub-pipeline is a row under its parent's row.
- **Documentation** keeps its own tree and takes folder titles from the folder files.

### 11. Search, the palette, the breadcrumbs and the assistant

- **Search** (`routes/search.ts`) returns folders, and returns a resource's title with its path beside it. It matches a title, a path and the title of the folder it is in, with the shared fuzzy match (`@volvel/markup/fuzzy`, #733).
- **The command palette** shows the same results, ranked the same way. A folder opens its folder page. A recent folder is kept, so the palette's kinds take `folder` (migration 0143).
- **The breadcrumbs** (`Crumbs`, `Shell.tsx:477`) show the titles of the folders between the section and the open object. Each crumb is a link. On a phone the trail stays one link back.
- **The assistant** (decision 0010) lists folders with their titles (`list_resources`, `kernel/assistant/read-tools.ts:540`). It finds a resource by its folder's title, and it says a folder's title with its path. It can draft a folder file with `draft_resource`. The line "never call it a folder" (`system.ts:90`) changes: a pipeline is a folder that runs.

### 12. Not in this decision

These are later, and nothing in 0.13 builds them:

- **Permissions for a folder.** A role is bound to a workspace or to one resource today. A folder's permissions need a rule for a resource that moves in or out, and a check of every place that reads permissions. Nobody asked for them yet.
- **Defaults that a folder gives what is in it**, such as a worker pool or a schedule. A value that comes from somewhere a reader does not see is the hidden layer that decision 0002 rejected ("Layers").
- **The assistant moving a folder.** It can draft a folder file. A move touches every resource in a folder, and it needs its own card that shows the review of section 8 first.
- **A pipeline's own schedule** under `pipeline:`. Decision 0027 says how one is added.

## Options considered

- **The folder file at the folder's own path, with folders in a namespace of their own.** The file's path reads better (`inventory`, not `inventory/folder`). But the path is unique across kinds in the registry, in drafts, in aliases and in every lookup by path (`resolveResource`, `kernel/resolve.ts:31`). Each of these then learns a second namespace. Fernhill alone has seven folders whose path another resource holds. Rejected.
- **Refuse a resource at a folder's path.** Fernhill's table `inventory` beside `inventory/` is a natural layout, and many repositories have it. Rejected.
- **A file for each kind of folder**, as today: `pipeline.yaml` for models, `index.md` for pages. Two places to say one folder's title, and nothing for a folder of flows. It is the "one concept, many places" failure (F7). Rejected.
- **`<folder>.folder.yaml` beside the folder.** One naming rule for every kind. Decision 0027 rejected the same for pipelines: a person who moves the folder leaves the file behind. Rejected.
- **Folder titles kept by the console only, not in a file.** A pull loses them, and the console and the repository become two models of one workspace (framework principle 14). Rejected.
- **A sub-folder of a pipeline as a pipeline of its own, run alone**, as in 0.12. The owner decided that runs and pauses cascade.
- **Refuse to move a folder that holds code-defined resources**, as a rename of one is refused now. The owner decided that the move is allowed, with the code listed.

## Consequences

What changes, and what breaks until it changes:

- **The manifest.** `files.ts`: the four naming functions, `isResourceFile` (`:1010`), `parseResourceFiles` (`:651`) and `parseRepositoryFiles` (`:1033`) learn `folder.yaml` and read `pipeline.yaml` for one minor. `bundle-check.ts:642-655` becomes the empty-folder check. `kinds.ts` gets the `folder` kind, and `pipelineKind` (`:2292`) is read only to convert it. The comment on the model kind (`kinds.ts:1797-1803`) changes.
- **The CLI.** `WORKSPACE_KINDS` (`packages/cli/src/build.ts:159`) gets `folder`. `volvel pull` writes `folder.yaml`. `volvel deploy` warns on `pipeline.yaml`. `volvel upgrade` renames it and moves docs front matter. `volvel pull` lists stale paths in TypeScript after a move. The tests in `build.test.ts` and `pull.test.ts` change.
- **Git sync** (`kernel/git.ts:1729`) writes `folder.yaml` through `movedFile`, and removes `pipeline.yaml` at its first push.
- **The deploy.** `KEPT_KINDS` and `KIND_ORDER` (`deploy.ts:1372-1386`) take `folder`. The deploy converts a `pipeline` manifest for three minor releases. The graph and status answers (`kernel/models.ts:275-300`) read the folder file. `pipeline-file.test.ts` and `models.test.ts` change.
- **The runner.** `pipelineModels` cascades. The API description of `…/models/run` (`routes/pipelines.ts:640-700`) changes: "every deployed model in that folder" becomes "in that folder and every folder under it". This changes what an existing caller runs, so the changeset is a minor with a note for operators and tenant developers.
- **Rename.** `FOLDER_STATE` is added beside `PATH_STATE`. The draft batch moves a folder. `cannotRename` keeps refusing a single code-defined resource, and allows it inside a folder's move.
- **Migration 0143.** Drafts of kind `pipeline` become drafts of the folder file. `member_recent_item` takes the kind `folder`.
- **Documentation.** These change: `docs-engine`'s `set.ts`, `among.ts`, `ops.ts` and front matter schema, `packages/docs/load.mjs`, the generators, `docs:check`, the docs app's navigation, and the console's docs editor (`Docs.tsx`, `model.ts`) with its words on `pages:` (`PageDetails.tsx:171`). Every page that says `pipeline.yaml` or `pages:` changes, with its fact-check record: `describe-a-pipeline.md`, `repository-layout.md`, `how-pipelines-work.md`, the build screens' pages and `start/explanation/concepts.md`, among others. The master spec's Pipeline line (`docs/master-spec.md:103`) changes.
- **The assistant.** `system.ts:90`, `list_resources`, `run-models.ts:77-80` and the console's context (`assistant/context.ts:49`) learn folders and sub-pipelines.
- **The console.** All resources (`Tenant.tsx:1006-1090`), the kind screens' lists, `pipelines/pipelineRows.ts`, `PipelinePage.tsx`, `Lineage.tsx`, `pipelines/graph.ts`, `Shell.tsx`'s breadcrumbs, the command palette and Old paths (`OldPaths.tsx`, which lists many aliases after one move).
- **The browser tests and fixtures.** `e2e/pipelines-list.spec.ts`, `e2e/pipelines-fernhill.spec.ts`, `e2e/documentation.spec.ts:54-58` (its fixtures say `pages:`), `e2e/polish-setup.ts` (the resources screen at `:573`, a docs fixture at `:371`, and `NOT_MEASURED` at `:627`), and the unit fixtures in `files.test.ts` and `PipelinesList.test.tsx`.
- **Fernhill.** Its four `pipeline.yaml` files become `folder.yaml`. Its handbook's three `index.md` files move their front matter. Its folders get titles, and one pipeline gets a sub-pipeline. `examples/fernhill/setup/setup.mjs` (its comment at `:1009`, and anything it drafts) follows.

What stays:

- A resource's path stays its identity and its key stays fixed (decision 0002).
- A folder of models with no file is a pipeline, as before.
- Decision 0001: the control plane runs no tenant code. The move of a code-defined resource changes its path in the registry, never its code.

## Open decisions, and the owner's answers

1. **The folder file's resource path is `<folder>/folder`, and `folder` is refused as the last part of another resource's path.** The other choice is a namespace for folders of their own, which changes every lookup by path (Options considered). Recommendation: `<folder>/folder`. The API shows it, and the console shows the folder's title and path.
   **Owner, 2026-12-12: `<folder>/folder`.**
2. **A folder with no models of its own and a sub-pipeline under it is a pipeline**, with a page, **Run** and **Pause**. Its run runs its sub-pipelines. The other choice is that only a folder with models of its own is a pipeline. Recommendation: it is a pipeline. Otherwise a folder that groups two pipelines has no way to run them together.
   **Owner, 2026-12-12: it is a pipeline.** A pipeline can have models of its own and sub-pipelines at the same time, and a sub-pipeline can have a parent pipeline at any depth.
3. **A repository deploy that moves a code-defined resource back to the path it had before a console move is refused.** The message names the resource, the TypeScript file, and the `path:` and `key:` to write. `--allow-move <path>` lets it through, as `--allow-delete <path>` does for the delete guard. The other choice is to let it move back and say so in the deploy summary. Then a folder splits in two at the next repository deploy, with no stop. Recommendation: refuse.
   **Owner, 2026-12-12: refuse, and name the fix.**
4. **An `index.md` keeps its own `title` and `description`.** The move copies them into `folder.yaml` and does not remove them, because a page needs a title (`schema.ts:178`). The folder file's title is the one shown for the folder. The other choice is that an `index.md` without a title takes its folder's title, which makes the title optional for one kind of page. Recommendation: copy and keep.
   **Owner, 2026-12-12: neither. An `index.md` takes its folder's title and description from `folder.yaml`, unless it sets its own.** The title is written once, in `folder.yaml`. An index page that sets a title keeps it as its own heading, which can differ from the folder's name in the navigation. The docs engine gains one rule: `title` is optional on an index page, and falls back to its folder file's `title` (`schema.ts:178`). The codemod moves the title and the description into `folder.yaml` and removes them from `index.md`, unless the two differ, in which case `index.md` keeps its own.
5. **A docs folder's file is kept beside its pages**, under the docs root (`platform/docs/handbook/folder.yaml`). A file found in the other place stays there. The other choice is one place for every folder file, in the resource folder. That takes a docs folder's file away from its pages, and away from the layout of Volvel's own docs. Recommendation: beside the pages.
6. **A run of a pipeline offers no "only its own models".** The owner decided that a run cascades. A sub-pipeline runs alone from its own page, and a model runs alone from its editor. Recommendation: no such option in 0.13.
   **Owner, 2026-12-12: no such option.**

### Also decided by the owner, 2026-12-12

- **Delete folder and everything in it** exists in the console. The person types the folder's path to confirm. The deploy review lists every resource that goes, and a rollback of the version brings them back.
