# Fact-check record: develop/how-to/folders/move-a-folder-with-code

## Claims

Lines are current at `origin/main` `19dcc7e0b`, 2026-12-13. Paths are under `apps/console/src` unless they start `packages/`, `apps/` or `examples/`. Checked against the code by the writer, and on a throwaway instance (http://localhost:8768) seeded by `examples/fernhill/setup/setup.mjs`, where the claim says ran. See the run log. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Moving takes `resource:write` on the workspace; deploying takes `deployment:write`; Workspace admin holds both | `kit/FolderActions.tsx` (`useFolderManage`); `apps/control-plane/src/routes/authoring.ts:561,583` | writer (#768), 2026-12-13 | holds |
| The repository side needs `bundle:write` and `deployment:write` | `develop/how-to/cli/deploy-a-repository` and its record | writer (#768), 2026-12-13 | holds |
| A draft that deletes something in the folder, or a draft or resource at a new path, stops the move, with these words | `apps/control-plane/src/kernel/folder-move.ts:459-478,603-608` | writer (#768), 2026-12-13 | holds |
| Inventory's page: "Its folder.yaml is kept in the repository", six scripts, **Code** | `screens/FolderPage.tsx`; ran | writer (#768), 2026-12-13 | holds; ran |
| **⋯** › **Rename…** or **Move…** with **Put it in** | `kit/FolderActions.tsx:179-180`; `kit/MoveFolder.tsx:209,265` | writer (#768), 2026-12-13 | holds; ran |
| The review's words: "New path:", "11 resources move: …", "beside this folder", "4 resources outside the folder name what moves…", **Change the repository's code** with `path:` and `key:` and code lines, "15 drafts are saved. One move saves at most 500." | `kit/MoveFolder.tsx:281,297,382,393,418-486`; `apps/control-plane/src/kernel/folder-move.ts:33,573` | writer (#768), 2026-12-13 | holds; ran |
| **Move 11 resources**, its toast, and the folder opens at its new path | `kit/MoveFolder.tsx:195,240` | writer (#768), 2026-12-13 | holds; ran |
| **Deploy**: **Moved folder**, rows **Renamed**, the code-defined script's sentence | `screens/Release.tsx:503-507,622` | writer (#768), 2026-12-13 | holds; ran |
| Old paths answer for 90 days | `apps/control-plane/src/kernel/resolve.ts:5,138` | writer (#768), 2026-12-13 | holds; ran (`inventory/check` answered with `stock/check`) |
| `volvel pull` writes `platform/stock/` and lists the code lines, word for word: every line that names a moved path, the console's resources included, as the review does | `packages/cli/src/moved.ts` (`movedReport`); `packages/cli/src/pull.ts`; `apps/control-plane/src/routes/authoring.ts` (`consoleMoved`) | builder (#829), 2026-12-14 | holds; ran (18 lines: the review's 17, and `apps/front-desk/Stock.tsx:99`, which the review does not read) |
| The old folder's files, not written by a pull, are kept with "moved in the console to stock/low. Delete this file", and the pull exits 1; `--force` deletes them | `packages/cli/src/pull.ts` (`pullInto`) | builder (#829), 2026-12-14 | holds; ran (`--force` said `removed  platform/inventory/…` for the five files) |
| The code lines as changed: `path:` and `key:` on `defineScript`, the new path elsewhere; `examples/fernhill/src/scripts.ts:526-527`, `apps/front-desk/Stock.tsx:99` | `examples/fernhill` | writer (#768), 2026-12-13 | holds; ran |
| The deploy's `Note:` and "Deployed version 6 … 0 created, 17 updated, 0 deleted, 122 unchanged." | ran | writer (#768), 2026-12-13 | holds; ran |
| Afterwards the scripts are `code`, keyed `inventory/…` | `GET …/resources/stock/check` | writer (#768), 2026-12-13 | holds; ran |
| The build's "refers to … which is not a script in this repository." | `packages/manifest/src/bundle-check.ts:325` | writer (#768), 2026-12-13 | holds; ran |
| The delete guard's words | `packages/cli/src/deploy.ts` | writer (#768), 2026-12-13 | holds; ran |
| `moved_back`'s words and `--allow-move` | `apps/control-plane/src/kernel/execution/deploy.ts:640-649,1502` | writer (#768), 2026-12-13 | holds; not run |
| "A folder cannot go inside itself." | `kit/MoveFolder.tsx:103` | writer (#768), 2026-12-13 | holds |
| The 500 limit's words | `apps/control-plane/src/kernel/folder-move.ts:611` | writer (#768), 2026-12-13 | holds; not run |
| The group's **Delete** with the number of drafts deletes the whole move; deleting one draft of it deletes the whole move | `screens/Release.tsx:411-419` (deletes through the first row's draft); `apps/control-plane/src/kernel/drafts.ts` | writer (#768), 2026-12-13 | holds; ran (deleting `front-office/registrations/folder` deleted the move's other drafts) |
