---
title: Repository layout and volvel.yaml
description: What a repository holds, where the CLI looks for each thing, the five keys of volvel.yaml, and what the CLI leaves unread.
subjects: [cli, repository]
---

A tenant's repository is a folder of YAML files and TypeScript that `volvel build` turns into one bundle. Most resources are files in the console's folder; scripts, and anything that shares values, are TypeScript exported from the entry file. This page lists what is where. For why a resource may be in code or in a file, see [Code or files](../../explanation/cli/code-or-files) and [Definitions in code](../../explanation/cli/definitions-in-code).

## Files and folders

:::file-tree
- fernhill-cli/
  - package.json
  - tsconfig.json
  - volvel.yaml
  - .gitignore
  - src/
    - index.ts
  - platform/
    - cli-ideas.table.yaml
    - revenue/
      - daily_by_clinic.model.yaml
    - docs/
      - support/refunds.md
  - tenant/
    - groups/
      - tech-desk.group.yaml
  - .platform/
    - bundle.json
    - local.json
    - pulled.json
    - volvel-env.d.ts
    - schemas/
:::

| Path | What it is | Who writes it |
| --- | --- | --- |
| `platform/` | The **console's folder**: every resource that is a file, named `<path>.<kind>.yaml`, such as a table's `<path>.table.yaml` and a model's `<path>.model.yaml`. The console edits these too. | `volvel pull`, `volvel convert`, or you. |
| `src/index.ts` | The **entry file**: every resource defined in code is exported from it. Only its exports count, and each definition is exported by name: a list is not deployed. Two `export *` that give the same name cancel that name out. | You. A starter made by `volvel init` keeps its entry file at `scripts/hello.ts` and says so in `volvel.yaml`. |
| `package.json`, `tsconfig.json`, `.gitignore` | A starter's dependency on `@volvel/sdk`, at the version of the CLI that wrote it or a later compatible one; a TypeScript settings file that includes `scripts` and `.platform/*.d.ts`; a `.gitignore` listing `node_modules/` and `.platform/`. | `volvel init`, once. |
| `platform/docs/` | Pages of documentation, as `<path>.md`. The page's path is its place under the folder. | `volvel pull`, or you. |
| `tenant/` | The tenant's access, as `<key>.<kind>.yaml`, for example `tenant/groups/tech-desk.group.yaml`. These files are read by `volvel tenant ...`, not by `build` or `deploy`. | `volvel tenant pull`, or you. |
| `volvel.yaml` | Says where things are, when they are not at the defaults. Optional. | You. A starter made by `volvel init` writes one that says `entry: scripts/hello.ts` and `resources: resources`, so its console's folder is `resources/`. `volvel convert` writes one when the repository has no `platform/` folder. |
| `.platform/` | What the CLI keeps in the repository. List it in `.gitignore`. | The CLI. |

`.platform/` holds:

| File | What it is |
| --- | --- |
| `bundle.json` | The bundle `volvel build` wrote. |
| `volvel-env.d.ts` | The names of your tables, events, variables and connections, for the types of your scripts. `volvel build`, `volvel dev` and `volvel types` write it. See [Generated types](generated-types). |
| `local.json` | The values of a local run: `connections`, `groups`, `secrets`, `variables`. You write it. See [Run a script on your machine](../../how-to/cli/run-a-script-locally). |
| `pulled.json` | What the last `volvel pull` wrote, by checksum, and the drafts it took. |
| `schemas/` | `<kind>.schema.json`, one file for each kind of file, from `volvel schemas`. |
| `run-<pid>-<time>.mjs` | A scratch file of a local run. It is removed when the run ends. |

## volvel.yaml

The file has five keys. Each is optional. Any other key is a build error, and `volvel pull` refuses the same file:

```text
volvel.yaml: has keys other than roots, ignore, docs, entry and resources: flavor.
```

| Key | Value | What it does | Default |
| --- | --- | --- | --- |
| `roots` | A list of folders | Gives a file its path from where it is. Under the root `src`, the file `src/lending/items.table.yaml` is the table `lending/items`. The console's folder is always a root. The longest root that holds a file wins. | none |
| `ignore` | A list of folders | Folders to leave unread, beside the ones always left unread. A folder named is skipped with everything under it. | none |
| `docs` | A list of folders | The folders of pages of documentation. Under `handbook`, the file `handbook/support/refunds.md` is the page `support/refunds`. A list here replaces the default. The console writes a new page in the first folder of the list, or in the default folder if the list has it. | `platform/docs`, that is `docs` inside the console's folder |
| `entry` | One path | The file that exports the code. | `src/index.ts` |
| `resources` | One path | The console's folder. | `platform` |

```yaml title="volvel.yaml"
roots:
  - src
docs:
  - handbook
ignore:
  - scratch
```

With that file, `volvel build` of a repository that holds `src/lending/items.table.yaml` and `handbook/support/refunds.md` (a page with a title) lists the table `lending/items` and the doc `support/refunds`, and does not read `scratch/`.

- `roots`, `ignore` and `docs` are lists of folders as text. A leading `./` or `/` and a trailing `/` are dropped. Each list holds at most 1,000 folders.
- A push from the console writes each file where these settings read it back as the same resource. If there is no such place, for example because `ignore` names the folder, the push writes nothing and names the file. `volvel pull` does the same.
- `entry` and `resources` are each one path as text, inside the repository, with `/` between its folders. The build refuses a path that has `..` or `\` in it, or that starts with a drive such as `C:`. It says that the path "cannot use `..` to leave the repository".
- A flag of a command wins over the file: `--entry <file>` and `--resources <folder>`. `pull` takes only `--resources`.
- If `resources` names a folder other than `platform`, that folder is the one that always gives paths; a `platform/` folder is then just a folder. A resource file in it is outside every folder that gives a path, and the build says so, naming the folder that does give paths (here `other`): `platform/cli-ideas.table.yaml: is outside every folder that gives a resource its path (other). Say its path in the file, as path: <path>, or keep it under one of them.`
- When the workspace follows a Git branch, the instance reads `volvel.yaml` too. A `resources` there decides where Git sync writes, and the Repository page shows the folder as read-only. `entry` is for the CLI only: the instance never builds code.

## What is never read

- `node_modules`, `dist`, `build`, and every folder whose name starts with a dot.
- Every folder `ignore` names. `ignore` does not apply to the tenant's access files: for those only `node_modules`, `dist`, `build` and dot-folders are skipped.

## Names of files

- A resource file is `<path>.<kind>.yaml`, for example `lending/items.table.yaml`. The path and the kind come from the name, so they cannot disagree.
- A script, a connector and a trigger source may also have a `.ts` of the same name beside the YAML, which holds its code. No other kind pairs with a `.ts`. Files like `vite.config.ts` or `orders.test.ts` belong to no resource.
- A page is `<path>.md` under a folder of pages. It starts with its title between two lines of `---` (`title: ...`); a page without them fails the build with `A page starts with its title between two lines of "---"`.
- Inside a YAML file the keys are `schemaVersion` (a whole number from 1) and `body` (a mapping), which are required, and `key`, `path` and `title`, which are optional. Any other key is an error naming the file: `has keys other than key, path, title, schemaVersion and body`.
- A model's file, `revenue/daily_by_clinic.model.yaml`, is the model `revenue/daily_by_clinic`, and that path is also the path of the table it builds. A model has no `.ts` beside it; its SQL is a block in the file, `sql: |`, so that `volvel build` can name the line; a file whose SQL is written another way fails the build. The exception is SQL with a control character in it, which a block cannot hold: the console writes it in quotes, and a problem in it is reported on the line of `sql:`. The models in its folder, `revenue`, are a pipeline. A folder of models inside it, such as `revenue/forecast`, is a sub-pipeline.
- A folder's file is `<folder>/folder.yaml`, for example `revenue/folder.yaml`. It gives the folder `revenue` a title, a description, an icon and an order, for a folder of any kind. Its path is `revenue/folder`. It is named for what it is, not `<path>.folder.yaml`. A folder with only that file is refused, and so is a `folder.yaml` at the top of `platform/`. See [the folder kind](../kinds/folder) and [Models in detail](../pipelines/models-in-detail#a-pipelines-folder-file).
- A folder that holds only pages has its `folder.yaml` beside its pages, under the folder of pages: `platform/docs/guide/folder.yaml`. The console writes it there, or in the folder of pages that `docs` in `volvel.yaml` names. Before 0.13.0, the console wrote it in the resource folder, as `platform/guide/folder.yaml`. That file still works. `volvel upgrade` moves it beside its pages, and the next push from Git sync moves it too. A `folder.yaml` that you keep somewhere else stays where it is. The folder `docs` and the folders in it have their files under the folder of pages too, whatever they hold: the file of the folder `docs/guide` is `platform/docs/docs/guide/folder.yaml`, because `platform/docs/guide/folder.yaml` names the folder `guide`.
- A path is lowercase letters, digits, hyphens and underscores, in folders. One path names one resource across all kinds.
- A file of an app: each part of its name may begin with one `_` or `.` followed by a letter or digit. `.` and `..` are refused, with a message that names the file and the rule.

## Editor schemas

`volvel schemas` writes the schema of each kind of file to `.platform/schemas/` and adds `yaml.schemas` to `.vscode/settings.json`, so a YAML-aware editor completes and checks `<name>.<kind>.yaml` as you type. It needs the `redhat.vscode-yaml` extension. If `.vscode/settings.json` is not plain JSON, the file is left alone and the JSON to add is printed. Run it again after you upgrade the CLI: the schemas come from the CLI, not from the instance. The kinds of tenant access have schemas too.

## Related

- [Code or files](../../explanation/cli/code-or-files)
- [Generated types](generated-types)
- [volvel convert](convert)
- [The command reference](../cli)
- [Bring console changes into the repository](../../how-to/cli/pull-console-changes)
