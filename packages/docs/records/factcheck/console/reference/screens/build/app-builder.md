# Fact-check record: console/reference/screens/build/app-builder

Code as of commit `5ebf1c80` (branch `phase-31-write-the-docs`), 2026-11-23. Written by the page's writer. Items marked "run" were also seen on the throwaway instance (`packages/docs/records/runs/console/how-to/app-builder/make-an-app.md` and its siblings). "Checked by" is left for the second agent. Paths are under `apps/console/src/` unless they start with `packages/` or `apps/control-plane`.

Checked by: second agent, 2026-11-23. The files were read at commit `87000022` (lines cited at `5ebf1c80` moved by a few lines; the claims hold at the places named unless a row says otherwise). Each label was also searched for in the console source; screen behavior was run on http://localhost:8091 as Maya Brooks, as a member with only interface:write, as a viewer and on a production workspace.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Title App Builder and the description line | `screens/Interfaces.tsx:57-60` | second agent, 2026-11-23 | holds (code read at 87000022; seen on the instance) |
| Production: notice "Apps are built in a dev workspace and promoted. Here they can be opened."; no Make an app, Rename, Remove; name is plain text | `Interfaces.tsx:45-54,63-67,86-92,149-213` | second agent, 2026-11-23 | holds (run on Clinics: notice, no end column, names are plain text, addresses are links) |
| Columns App, Pages ("reads" tables), State, Address, then actions | `Interfaces.tsx:82-148` | second agent, 2026-11-23 | holds (code read at 87000022; seen on the instance) |
| State tags: Published vN (tooltip), Not published (tooltip), Being removed, Edits not published, edited ago | `Interfaces.tsx:114-131` | second agent, 2026-11-23 | holds (code read at 87000022; seen on the instance) |
| Address: URL link in new tab, "Once it is published", "No app serves it" | `Interfaces.tsx:136-147` | second agent, 2026-11-23 | holds (code read at 87000022; seen on the instance) |
| Empty state text | `Interfaces.tsx:76-80` | second agent, 2026-11-23 | holds; run on a production workspace with no apps: the text shows with no button (page now says so) |
| Make an app needs resource:write or interface:write alone; disabled with tooltip; line under the description | `Interfaces.tsx:39-54,62`; `kit/Can.tsx:176-191,238-262` | second agent, 2026-11-23 | corrected: the line reads "You can see this workspace's apps, not change it. It needs resource:write, or interface:write alone." plus whom to ask; Rename, Remove and Discard draft stay enabled for a viewer (run: Amara Okafor, viewer) |
| Dialog description text | `Interfaces.tsx:223-228` | second agent, 2026-11-23 | holds (code read at 87000022; seen on the instance) |
| Name: required, 100 characters, count shown; Address hint; address is lower-case letters, digits and dashes, 40 characters, filled from the name until typed in | `Interfaces.tsx:274-297`; `screens/builder/data.ts:27-43`; `screens/builder/names.ts:49` | second agent, 2026-11-23 | holds; added the past-100 behavior (run: 120 typed shows 'Use at most 100 characters. This is 120.' and the save is refused with the manifest message) |
| Make the app is off while the address is empty; saves interface `screens/<address>` with one page `main` titled by the name, and app `<address>` with `interface:`; opens the builder | `Interfaces.tsx:237-262,301-303` | second agent, 2026-11-23 | holds (code read at 87000022; seen on the instance) |
| Taken address: "Something already exists at this path. Choose another, or open that one."; the interface draft is removed again if the app's save fails | `ask.tsx:114-117`; `Interfaces.tsx:263-268` | second agent, 2026-11-23 | holds (run: path_taken text under Address, nothing made) |
| Rename dialog text, field, "The address stays", Save as a draft off until the name differs; changes interface and app title in one batch; toast "A draft renames X to Y." with Review and deploy | `Interfaces.tsx:324-436` | second agent, 2026-11-23 | holds (run: dialog text, 14 of 100, 'The address stays chk2-alpha', Save as a draft off until the name differs) |
| Rename disabled for a repository app with the tooltip | `Interfaces.tsx:155-177`; `screens/ResourceIdentity.tsx:27-37` | second agent, 2026-11-23 | holds (code read at 87000022) |
| Discard draft beside Remove for a deployed app with edits; Remove text includes the replace sentence | `Interfaces.tsx:176-210` | second agent, 2026-11-23 | holds (run: Edits not published row shows Rename, Discard draft, Remove) |
| Remove / Discard draft / Keep this app: titles, texts, buttons and actions | `kit/RemoveDraftButton.tsx:18-35,80-123` | second agent, 2026-11-23 | holds; run: the three dialogs read on Remove, Discard draft and Keep this app |
| A never-deployed app shows Discard draft in place of Remove | `Interfaces.tsx:196-204`; `RemoveDraftButton.tsx:19,28-34` | second agent, 2026-11-23 | holds (run) |
| Repository app: text "Managed in the repository: the app is removed there.", no button | `RemoveDraftButton.tsx:73-79` | second agent, 2026-11-23 | holds (code read at 87000022; seen on the instance) |
| List needs resource:read, or interface:read alone | `apps/control-plane/src/routes/interfaces.ts:100-101` | second agent, 2026-11-23 | holds (run: the same member read the list) |
| Write needs resource:write, or interface:write alone | `apps/control-plane/src/routes/authoring.ts:582,592-594` | second agent, 2026-11-23 | holds (run: a member with only interface:write made, published and removed apps) |
| App maintainer holds interface:*, data:read, data:write, app:read | `builtinRoles.ts:8-17` | second agent, 2026-11-23 | corrected: the role also holds workspace:read, table:read, dashboard:read, dashboard:write (builtinRoles.ts:8-17; roles API); page fixed |
| Help topic build-screens; editor topic build-screens-editor | `nav.ts:125,317` | second agent, 2026-11-23 | holds (code read at 87000022) |
| Keep this app throws away the draft that removes the app, and the edits it replaced are gone | `kit/RemoveDraftButton.tsx:96-111` (deletes the draft at the path) | second agent, 2026-11-23 | holds (run: a row with Edits not published, Remove, then Keep this app: the row came back as Published v1 with no Edits not published) |
| A name past 100 characters: field message, save refused | `screens/builder/names.ts:49`; manifest title limit | second agent, 2026-11-23 | holds (run) |
| At 390 px the list's table scrolls sideways inside its frame; no page overflow; dark and light read | run at 390, 768, 1440; light and dark | second agent, 2026-11-23 | holds as seen; the table's narrow-width stacking is another lane's work |
| The Folders section (#764): rows in the workspace's folders with icon, title, path and count; untitled folders by their last part; folders with none of the kind left out; the top last; open at first; `?closed=` kept through a reload; the keys; a search opens the folders and matches folder titles; the folder's ⋯. | kit/FolderTable.tsx, kit/folderTree.ts; screens/Interfaces.tsx (`FolderTable`) | writer, run on the instance 2026-12-13, and kit/FolderTable.test.tsx, kit/folderTree.test.ts | holds |

### #768 part two, 2026-12-13, writer

Lines are current at `origin/main` `19dcc7e0b`. Paths are under `apps/console/src` unless they start `packages/`, `apps/` or `examples/`. Checked on a throwaway instance (http://localhost:8768) seeded by `examples/fernhill/setup/setup.mjs` where the result says ran or walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **Open folder** opens the folder's page; the folder actions follow, in a dev workspace with `resource:write` | `kit/FolderTable.tsx:97-113,261-264`; `kit/FolderActions.tsx:179-194` | writer (#768), 2026-12-13 | holds; the picture `console/folder-tree` (Flows) |
| A breadcrumb's folder opens the list at that folder (`?folder=`), opening the folders above, marking and scrolling to its row | `kit/trail.ts:45-76`; `kit/FolderTable.tsx` (`?folder=`) | writer (#768), 2026-12-13 | holds |
