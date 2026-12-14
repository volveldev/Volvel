# Fact-check record: develop/how-to/folders/organize-a-workspace

## Claims

Lines are current at `origin/main` `19dcc7e0b`, 2026-12-13. Paths are under `apps/console/src` unless they start `packages/`, `apps/` or `examples/`. Checked against the code by the writer, and on a throwaway instance (http://localhost:8768) seeded by `examples/fernhill/setup/setup.mjs`, where the claim says ran. See the run log. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **New** › **Folder**, **Name**, **Title**, **Create folder**, its toast, "Draft, never deployed" | `screens/FolderPage.tsx:925,945,950,965,975` | writer (#768), 2026-12-13 | holds; ran |
| **⋯** › **Edit details…**, **Description**, **Select icon…**, the icon grid's search and **Save**, the toast | `kit/FolderActions.tsx:356,371,413`; `kit/IconPicker.tsx:271,297` | writer (#768), 2026-12-13 | holds; ran |
| `credit-card` is one of the icons a site can draw | `packages/docs-site` `DOCS_ICON_NAMES` | writer (#768), 2026-12-13 | holds |
| The file as written builds; a `folder.yaml` in an empty folder is refused, word for word | `packages/manifest/src/bundle-check.ts:655`; `packages/manifest/src/files.test.ts:962` | writer (#768), 2026-12-13 | holds; ran `volvel build` |
| **New** on a folder page starts the resource in the folder; a kind screen's **⋯** has **Open folder** and **New … here** | `screens/FolderPage.tsx`; `kit/FolderTable.tsx:97-113`; `screens/Flows.tsx:113` | writer (#768), 2026-12-13 | holds; the picture `console/folder-tree` |
| **Move…**, **Put it in** "Money (money)", **Name** empty at first, "New path: money/payments", "2 resources move: 1 folder and 1 trigger.", **Move 2 resources**, the toast | `kit/MoveFolder.tsx:195,209,240,265,281,297` | writer (#768), 2026-12-13 | holds; ran |
| In the repository: `git mv`, `key:` with the old path, the build's list | `packages/manifest/src/kinds.ts` (`key`); ran `volvel build` | writer (#768), 2026-12-13 | holds; ran |
| The build's "refers to … which is not an event in this repository." | `packages/manifest/src/bundle-check.ts:325` | writer (#768), 2026-12-13 | holds; ran |
| **Order**: drag, or :kbd[Alt] and an arrow; what it leaves out comes after, by title | `kit/FolderActions.tsx:420`; `packages/manifest/src/kinds.ts:2302` | writer (#768), 2026-12-13 | holds |
| **Deploy**: the group **Moved folder**, the folder file under **Folders**, **Deploy 3 changes** | `screens/Release.tsx:622`; ran | writer (#768), 2026-12-13 | holds; ran |
| The result: Money's page and **Triggers** | ran | writer (#768), 2026-12-13 | holds; ran |
| "There is a folder file at money already." | `screens/FolderPage.tsx:932` | writer (#768), 2026-12-13 | holds |
| The name's rule's words | `kit/MoveFolder.tsx:101` | writer (#768), 2026-12-13 | holds; ran (shown on an empty **Name**) |
| `rename_suspected` and what it holds back: runs of a script or flow, a table's rows, access given by hand | `apps/control-plane/src/kernel/execution/deploy.ts:660-668,1297-1340` | writer (#768), 2026-12-13 | holds |
