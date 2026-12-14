# Fact-check: console/reference/screens/configure/variables.md

Lines are current at commit `5ebf1c80` (branch phase-31-write-the-docs). Second check: Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Variables are strings up to 65,536 characters; PUT body. | `apps/control-plane/src/routes/execution.ts:3328-3340` | writer, 2026-11-23 | holds |
| `variable.set` audit keeps the value. | `apps/control-plane/src/routes/execution.ts:3358-3365` | writer, 2026-11-23 | holds |
| List description, button **Set variable**, columns Variable, Read by, For, Value here. | `apps/console/src/screens/Execution.tsx:958-1030` | writer, 2026-11-23 | holds; seen |
| Value here: value, **Empty**, "Default: …"/"Default: none". | `apps/console/src/screens/Execution.tsx:1030-1042` | writer, 2026-11-23 | holds; Default: 10 and 12 seen |
| Draft and arrives tags; draft-new links to the editor. | `apps/console/src/screens/Execution.tsx:975-1000` | writer, 2026-11-23 | holds (code) |
| Set variable dialog: Variable picker with hints, Value optional with hint; toasts. | `apps/console/src/screens/Execution.tsx:1048-1070` | writer, 2026-11-23 | holds (code); sheet and list seen |
| Row buttons Set / Change / Use default; confirm text; not for draft-new or removed. | `apps/console/src/screens/Execution.tsx:1072-1090` | writer, 2026-11-23 | holds; Set and Change seen |
| Sheet titles, hints (default / no default), Cancel / Save, toast "X is set in this workspace." | `apps/console/src/screens/VariableSheet.tsx:48-78` | writer, 2026-11-23 | holds; seen |
| Page: Change value / Set value; meta; Used by with "reads it". | `apps/console/src/screens/ObjectPages.tsx:200-272` | writer, 2026-11-23 | holds; seen |
| A script reading a variable with neither a value nor a default fails with 404 "The variable X was not found." | `apps/control-plane/src/routes/worker.ts:640-672` | writer, 2026-11-23 | holds (code) |
| An empty set value is returned, not the default. | `apps/control-plane/src/routes/worker.ts:660-664` | writer, 2026-11-23 | holds |
| `?setup=<path>` fills the Variable field. | `apps/console/src/screens/Execution.tsx:965 (setupField)` | writer, 2026-11-23 | holds |
| Read-only line and tooltip; `variable:write` / `variable:read`. | `apps/console/src/screens/Execution.tsx:969; apps/control-plane/src/routes/execution.ts:3249,3300,3328,3373` | writer, 2026-11-23 | holds |
| Flows do not read variables; steps hand over connections, tables, events. | `packages/sdk/src/index.ts:859-870; packages/manifest/src/kinds.ts (grants)` | writer, 2026-11-23 | holds |

## Second check, 2026-11-23

Checked by: second agent, 2026-11-23. Source commit `87000022`.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| List description, button, columns, tags, Value here states, row buttons, confirm, empty text. | `Execution.tsx:956-1100`, `kit/references.tsx:55-57` | second agent, 2026-11-23 | holds |
| Sheet title, hints, buttons; page strings; the 404 "The variable X was not found."; an empty value is returned, not the default. | `VariableSheet.tsx:48-78`; `routes/worker.ts:636-672`; `ObjectPages.tsx:200-272` | second agent, 2026-11-23 | holds |
| The tooltip is "It needs variable:write." followed by whom to ask. | `kit/Can.tsx:243` | second agent, 2026-11-23 | corrected in the page |
| 390 px dark and 768 px light: no page scroll. | walk | second agent, 2026-11-23 | holds |

No sentence describes a listed fault.

## Phase 34, A7 (YAML first), 2026-11-24

Commit `d619bfbd` plus the working tree. Written by the A7 writer; second agent checked 2026-11-24 (a7r). Run on the throwaway instance of lane a7 (http://localhost:8712, Fernhill seeded).

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A variable is a `.variable.yaml` file or `defineVariable`. | `schemas/files/variable.v1.schema.json` | writer, 2026-11-24 | holds as run (deployed) |

### Second check (a7r), 2026-11-24, second agent

Lane a7r build, `pnpm docs:check` passes. Second agent, 2026-11-24. Read against `apps/console/src/screens/Execution.tsx` and `Dashboards.tsx` for **Draft, never deployed**; the variable file validates and builds (quickstart run). Holds.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The Folders section (#764): rows in the workspace's folders with icon, title, path and count; untitled folders by their last part; folders with none of the kind left out; the top last; open at first; `?closed=` kept through a reload; the keys; a search opens the folders and matches folder titles; the folder's ⋯. | kit/FolderTable.tsx, kit/folderTree.ts; screens/Execution.tsx (Variables, `folders=`); screens/ResourceEditor.tsx (`startPathIn`) | writer, run on the instance 2026-12-13, and kit/FolderTable.test.tsx, kit/folderTree.test.ts | holds |

### #768 part two, 2026-12-13, writer

Lines are current at `origin/main` `19dcc7e0b`. Paths are under `apps/console/src` unless they start `packages/`, `apps/` or `examples/`. Checked on a throwaway instance (http://localhost:8768) seeded by `examples/fernhill/setup/setup.mjs` where the result says ran or walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **Open folder** opens the folder's page; the folder actions follow, in a dev workspace with `resource:write` | `kit/FolderTable.tsx:97-113,261-264`; `kit/FolderActions.tsx:179-194` | writer (#768), 2026-12-13 | holds; the picture `console/folder-tree` (Flows) |
| A breadcrumb's folder opens the list at that folder (`?folder=`), opening the folders above, marking and scrolling to its row | `kit/trail.ts:45-76`; `kit/FolderTable.tsx` (`?folder=`) | writer (#768), 2026-12-13 | holds |
