# Fact-check record: console/reference/screens/build/resources

Rewritten for #766, when All resources became the folder page, 2026-12-13, branch `feat/766-folder-page`. Paths are under `apps/console/src`. FP = `screens/FolderPage.tsx`, FA = `kit/FolderActions.tsx`, FD = `kit/folderDelete.ts`, FK = `kit/folderKinds.ts`. Written by the page's writer against the code of this branch, its unit tests (`FolderPage.test.tsx`, `kit/folderDelete.test.ts`, `kit/FolderTable.test.tsx`, `DeployReview.test.tsx`) and a walk of a Fernhill seed on a throwaway instance.

| Claim | Source | Checked by | Result |
| --- | --- | --- | --- |
| Addresses `resources`, `resources/f/{folder}`; `new/…` and `edit/…` stay the editor's | `screens/Tenant.tsx` (the `resources` routes); `kit/FolderTable.tsx` `folderHref` | writer, 2026-12-13, unit tests and the walk | holds |
| `?q=` and `?kind=` are kept in the address | FP `useUrlParam("q")`, `useUrlParam("kind")` | writer, unit tests "the kind filter is kept…", "a search looks under the folder…" | holds |
| An old address of a moved folder opens the folder at its new path while the old paths answer (90 days) | FP (the effect on `folder.path !== path`); `apps/control-plane/src/routes/folders.ts` (`folderMovedTo`); `kernel/resolve.ts` `ALIAS_DAYS` | writer, unit test "an old address of a moved folder…" | holds |
| Heading: icon, title or last part of the path, path, where its folder.yaml is kept, counts by kind, description, Folder · pipeline | FP `header`, `keptWords`; FK `kindCounts` | writer, unit test "a folder shows its title…" | holds |
| Folders, then items in one group per kind, in the order of the navigation; inside a group the folder's order then titles; each item with title, path, where defined, version, when it changed | FP `Contents`, `ItemGroup`, `itemGroups`; FK `KINDS`; `kernel/folders.ts` `byOrder` | writer, unit tests | holds |
| Search through the folder at any depth by title, path, kind and folder title; "No resources match" with Clear | FP `useSearch`; `routes/folders.ts` `deep`; `kit/SearchBox.tsx` `noMatch` | writer, unit test, `folders.test.ts` "deep lists…" | holds |
| New: Folder, then Flow, Script, Connection, Connection group, Variable, Event, Schedule, Trigger, Data source, each started in the open folder (`?in=`) | FP `newKinds`; `kit/objects.tsx` `EDITED_KINDS`; `kit/folderTree.ts` `startPathIn` | writer, unit test "New offers Folder first…" | holds |
| A folder's ⋯: Edit details…, Edit icon…, Move…, Rename…, Open pipeline / Pause / Resume, Remove title and description, Delete folder and everything in it… — on the page and in each kind screen's folder tree | FA `useFolderActions`; FP `pipelineItems`; `kit/FolderTable.tsx` `folderMenu` | writer, unit tests in `FolderPage.test.tsx` and `kit/FolderTable.test.tsx` | holds |
| Edit details: Title, Description, Icon (Select icon…), Order by drag or Alt and an arrow; saves a draft of folder.yaml | FA `FolderDetails`, `saveFolderFile`; `packages/ui/src/drawer/SortableRows.tsx` | writer, the walk | holds |
| The icon picker's note in the console | FA `FOLDER_ICON_NOTE` | writer | holds |
| Delete folder and everything in it: lists by kind, what the repository's code defines stays, type the path, one batch, at most 500 | FA `DeleteFolder`; FD `planFolderDelete`; `routes/authoring.ts` (`changes` `maxItems`) and `kernel/authoring.ts` (a code resource is not deleted by a draft) | writer, `kit/folderDelete.test.ts` | holds |
| Deploy shows a deleted folder as one group, Deleted folder, and its Delete button deletes the group's drafts | `screens/Release.tsx` (`groupFolderDeletes`, `deleteFolderDrafts`) | writer, `DeployReview.test.tsx` | holds |
| New folder: Name, Title, Create folder; the draft folder shows with "Empty. Add something to it before you deploy it."; a deploy refuses a folder.yaml over an empty folder | FP `NewFolder`, `EMPTY_WORDS`; `packages/manifest/src/bundle-check.ts` (the empty-folder check, #760) | writer, unit test "New folder asks…" | holds |
| States: loading, failure with Try again, a folder not there (also one the person cannot read), an empty draft folder, no resources, the draft marks | FP; `kit/LoadState.tsx`; `kit/status.tsx` `DraftMark`; `routes/folders.ts` (a folder that holds nothing the caller reads is left out, so it is a 404) | writer, unit tests | holds |
| Production: no New, no folder actions | FP (`writable`), `kit/FolderTable.tsx` (`managing`) | writer, unit test "in production…" | holds |
| New › Page opens the docs editor with the path started in the folder (`?in=`) | FP `newKinds`; `screens/docs/DocEditor.tsx` (`startPathIn`) | writer, 2026-12-13, `editor-first-save.test.tsx`, unit test "New offers Folder first…" and the walk | holds |
| A sub-folder or a resource that a draft deletes or moves stays, marked "Removing" or "Moving to <path>", in the Deploy screen's words; no actions on it | FP `shownItems`, `shownFolders`, `folderGoing`, `GoingMark`; `kit/folderMoves.ts` `folderMoveOf` | writer, unit test "a sub-folder or an item that a draft deletes or moves stays…" and the walk | holds |
| The ⋯ of a folder in Saved queries on Queries is the same | `kit/FolderTable.tsx` `useFolderManage`, `folderNodes`; `kit/SqlWorkbench.tsx` | writer, `Queries.test.tsx` and the walk | holds |
| The palette offers Pin to the palette and New folder here on a folder's page | FP (`Current`); `kit/CommandPalette.tsx` (`current.pin`) | writer, unit test "the palette can pin the folder…" | holds |

### #768 part two, 2026-12-13, writer

Lines are current at `origin/main` `19dcc7e0b`. Paths are under `apps/console/src` unless they start `packages/`, `apps/` or `examples/`. Checked on a throwaway instance (http://localhost:8768) seeded by `examples/fernhill/setup/setup.mjs` where the result says ran or walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The picture `console/folder-page` is Inventory's page | `packages/docs/shots/folders.mjs` | writer (#768), 2026-12-13 | holds; taken and looked at, light and dark |
| On a kind's screen the ⋯ starts with **Open folder** and **New … here** | `kit/FolderTable.tsx:97-113` | writer (#768), 2026-12-13 | holds; the picture `console/folder-tree` |
| **Move…** asks **Put it in** (with "The top of the workspace") and **Name**; **Rename…** the **Name**; "New path:"; the review's parts; **Change the repository's code**; the button and the toast with **Open Deploy**; not shown for an empty folder | `kit/MoveFolder.tsx:195-196,209,240,265,281,382-486`; `kit/FolderActions.tsx:179-180` | writer (#768), 2026-12-13 | holds; ran (the ⋯ of the empty `money` had no **Move…**) |
| **Moved folder** on the Deploy screen | `screens/Release.tsx:622` | writer (#768), 2026-12-13 | holds; ran |
