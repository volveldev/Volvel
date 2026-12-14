# Fact-check record: console/how-to/docs/give-a-folder-an-icon.md

Lines are current on the branch feat/800-folder-icon-picker (from `ae9977511`). Paths are under `apps/console/src` unless they start with `apps/` or `packages/`. Written by the builder of #800.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **Edit icon…** is in a folder's menu (**More for <title>**) and opens a grid of icons, each with its name; the folder's icon now is selected. | screens/docs/Docs.tsx:520, 732-738; kit/IconPicker.tsx:94-105, 295-330 | builder, run on the instance 2026-12-13 at 1440, 768 and 390 px, light and dark | holds as written |
| The grid's icons are the site's own list, `DOCS_ICON_NAMES`; **No icon** is first. | kit/IconPicker.tsx:1, 94; packages/docs-site/src/icons.ts:117 | builder, unit test kit/IconPicker.test.tsx | holds as written |
| **Search the icons** narrows the grid, and a small spelling mistake still finds the icon ("lifebuoy" finds life-buoy). | kit/IconPicker.tsx:90-93; packages/markup/src/fuzzy.ts | builder, run and unit test | holds as written |
| ↓ goes into the grid, the arrow keys move, Enter saves, a letter goes back to the search; **Cancel** or Esc changes nothing. | kit/IconPicker.tsx:186-240 | builder, run by keyboard at every width | holds as written |
| The notice "<title> has the icon <name> now." with **Undo**; the tree shows the icon. | screens/docs/Docs.tsx:443-449, 1083-1090 | builder, run | holds as written |
| The icon is `icon:` under `body:` in the folder's `folder.yaml`, saved as a draft. | packages/docs-engine/src/ops.ts `planFolderIcon`; packages/docs-engine/src/folder.ts | builder, unit test screens/docs/Docs.test.tsx | holds as written |
| A site draws a folder's icon on its home page and in its menu of collections, and `book-open` when it has none or an unknown one; a deeper folder's icon is not drawn. | packages/docs-site/src/render.ts:244-262, 672 | builder, run on the draft preview | holds as written |
| For a folder not directly in a site's folder, the grid says "A docs site does not draw the icon of this folder. The console shows it in the folder tree and on its folder page." (the owner's wording, 2026-12-13, #766) | screens/docs/Docs.tsx `NOT_DRAWN`, `drawnBySite`; kit/IconPicker.tsx `note` | builder, unit tests kit/IconPicker.test.tsx and screens/docs/Docs.test.tsx | holds as written |
| `volvel build` and a deploy warn of a name not in the list, with the nearest name. | packages/docs-engine/src/set.ts `ICON_UNKNOWN`; packages/cli/src/build.ts; apps/control-plane/src/kernel/execution/deploy.ts | builder, unit tests (docs-engine folder.test.ts, control-plane docs-apps.test.ts) | holds as written |
