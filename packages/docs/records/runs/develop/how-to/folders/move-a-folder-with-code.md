# Run log: develop/how-to/folders/move-a-folder-with-code.md

- Instance: a throwaway one at http://localhost:8768, seeded by `examples/fernhill/setup/setup.mjs` from the branch `docs/folders-768-part-two` (`origin/main` `19dcc7e0b`), without VetSupply's MySQL and Riverside's lab, so `vetsupply/` and `lab/` were left out of the seed's deploy. The CLI was the branch's `packages/cli/dist/bin.js`. 2026-12-13.
- The console was driven as Maya Brooks by a Playwright script at 1440 px. The repository was a scratch copy of `examples/fernhill` with `volvel pull` and `volvel deploy` run against the instance with Maya's API key.

## The steps as followed

1. **All resources** › **Inventory**: "Its folder.yaml is kept in the repository"; six scripts, each **Code**.
2. **⋯** › **Rename…**: the dialog "Rename inventory". Typed `stock`. The review said "New path: stock", "11 resources move: 6 scripts, 1 event, 1 flow, 1 folder, 1 schedule and 1 variable.", "The table inventory is beside this folder, not in it. It keeps its path.", "4 resources outside the folder name what moves. Each is saved as a draft with the new path:", then **Change the repository's code** with `Write path: "stock/check", key: "inventory/check"` for each script and the code lines (`src/scripts.ts:528` and the others), then "15 drafts are saved. One move saves at most 500."
3. **Move 11 resources**: "Moved 11 resources from inventory to stock in drafts. Deploy the drafts to make the move.", and the page opened `resources/f/stock`.
4. **Deploy**: the group **Moved folder** `inventory` to `stock`, 11 resources, each **Renamed**; each script said "The repository's code defines this script. It moves with its folder, and stays the repository's. …". The button said **Deploy 17 changes**: the 15 drafts of the move and 2 drafts the seed had left (`front-desk-board`). Deployed as version 5.
5. `volvel pull --tenant fernhill --workspace sandbox` in the scratch repository: it wrote `platform/stock/`, then kept the hand-written files of `platform/inventory/` ("not in the console: a deploy of this folder would add it") and exited 1, before the list of moved lines. Deleted those files with `git rm`, and pulled again: exit 0, and the list of 9 lines as the page shows it.
6. Changed the 9 lines as listed (`path:` and `key:` for the six `defineScript` calls, the new path for the three other lines).
7. `volvel deploy --tenant fernhill --workspace sandbox`: five `Note:` lines, such as `stock/check (script): /body/uses/events/0 names "inventory/low" by its key. It is at "stock/low" now.`, then "Deployed version 6 to sandbox (dev): 0 created, 17 updated, 0 deleted, 122 unchanged."
8. `GET …/resources/stock/check`: ownership `code`, key `inventory/check`. `GET …/resources/inventory/check` answered with the same resource.

## The refusals, each run in the scratch repository

- Deploy after the pull, before the code changed: the build said `stock/half-hourly (schedule): script refers to "stock/check", which is not a script in this repository.`, and three more of the same for the flow `stock/reorder`.
- Deploy of the repository as it was, without a pull: `This deploy would delete 15 resources made in the console, because this repository has no file for them: …`.
- `moved_back`: not run. Its words were read from `apps/control-plane/src/kernel/execution/deploy.ts:648`.
- The in-the-way reasons and the 500 limit: not run. Read from `apps/control-plane/src/kernel/folder-move.ts:467-476,611` and `apps/console/src/kit/MoveFolder.tsx:101-103`.

## Found, and not written around

- `volvel pull` exits 1 before its list of moved lines whenever it keeps a file, and its advice to run it again with `--force` does not help. The page says to delete the old folder's kept files, then pull again, which is what worked. Filed as #829, with the docs folder files that the pull also kept.
- The list of the console's review has 17 lines, `volvel pull` lists 9: the review also lists lines that name a resource the console keeps (`inventory/reorder`). The page quotes each as it is.
- On **Deploy**, the drafts that change the code-defined interfaces `screens/operations` and `screens/performance` say that they move with their folder; they do not. Filed as #830. The page quotes the words of a moved script only.

## Run again for #829 (2026-12-14)

- On a throwaway instance (http://localhost:8828) seeded by `examples/fernhill/setup/setup.mjs`, `inventory` was moved to `stock` (`POST …/drafts/batch {move}`) and deployed (version 5). In a scratch copy of `examples/fernhill`, with no `.platform/pulled.json`, `volvel pull --tenant fernhill --workspace sandbox` listed the 18 lines as the page shows them, then the five files of `platform/inventory/` as `moved in the console to stock/…. Delete this file`, and exited 1. The docs folder files were not listed.
- `volvel pull … --force` said `removed  platform/inventory/…` for the five files. A third pull exited 0 and listed the lines again.
- The review (`GET …/move-effects/inventory?to=stock`, before the move) listed 17 lines. The pull lists those 17 and `apps/front-desk/Stock.tsx:99`: the review reads the TypeScript that a deploy carries for its scripts, and an app's own code is not in it.
- The seed could not reach this machine's MySQL and SQL Server, so `platform/vetsupply/` and `platform/lab/` were not in the console, and the pull kept them as `not in the console`. They were deleted from the scratch copy before the third pull.

## Not run

- The steps at 768 and 390 px: the dialog and the Deploy screen were read at 1440 px only.
