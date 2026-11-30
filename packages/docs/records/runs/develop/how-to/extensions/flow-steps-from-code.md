# Run log: develop/how-to/extensions/flow-steps-from-code.md

- Instance: http://localhost:8091, the throwaway instance seeded by `examples/fernhill/setup/setup.mjs`, commit `5ebf1c80` (branch phase-31-write-the-docs). Signed in as Maya Brooks (`maya.brooks@fernhill.example`, tenant admin), in Fernhill's Sandbox (dev) workspace, at 1440 px, light theme, Playwright headless. No other width or theme was run.
- Only the console tab and the palette were run. The Code tab was type-checked, not deployed.

1. **Build > Scripts > New script** (`scripts/new`), path `ext31/count-things`. **Settings** was open on a new script. **Use as a flow step** had **Step name**; typing "Count things" showed **Icon**, **Group** and **A step may hand it**. **Icon** listed None and Checklist, Document, File, Folder, Globe, Health, Home, Inbox, Mail, Package, Paw, People, Receipt, Settings, Signal, Stethoscope, Table, Tools, Truck, Wallet. Icon Table, Group "Fernhill steps", **A step may hand it** offered A connection, A table, An event; A table chosen. **Save draft**, **Deploy > This change only**.
2. A new flow (`flows/new`), **Add step**: the list had **CORE** (HTTP request, Send email, Read rows, Write a row, Publish an event, each with its description), **SCRIPTS** (every other script by path) and **FERNHILL STEPS** with "Count things". The icon beside it was not looked at.
3. The code sample was added to `examples/fernhill/src` in the walk tree and type-checked with `tsc --noEmit -p examples/fernhill`: no errors. It was removed again. `.meta({ "x-pick": "table" })` was checked to reach the JSON Schema (`{"type":"string","x-pick":"table","title":"Table"}`).
4. Not run: using the new step in a flow and running the flow, the step form's table list, `volvel deploy` of the Code tab, and the deploy refusals.

## Second check, 2026-11-23 (second agent)
- Dev workspace of my own `ext31-dev` and, for the console part, Fernhill's Sandbox, as Maya Brooks, 1440 px light, Playwright headless; the CLI was `packages/cli/dist/bin.js` with an API key made for the check, from a scratch project outside the repository (SDK linked from the working tree).
- Code tab run: the page's sample (`src/steps.ts`, with a small `appointments` table in `src/model.ts`) deployed to `ext31-dev`: `Deployed version 14 to ext31-dev (dev): 3 created, 0 updated, 0 deleted, 7 unchanged.` with `created  table      appointments`, `script     reports/count-rows`, `flow       reports/count-appointments`.
- Refusals run: removing `takes: ["table"]` gave `reports/count-appointments (flow): /body/nodes/count/with/tables/0 hands a table to the script "reports/count-rows", which does not take one. A script says what it takes with `node.takes`.`; handing a table path that does not exist gave `... refers to "ghosts", which is not a table in this repository.`
- In the flow editor of `ext31-dev` (**Flows > New flow > Add step**): the palette had **Starts**, **Steps**, **Logic**, **Core** (HTTP request, Send email, Read rows, Write a row, Publish an event), **Reports** with "Count rows" and **Scripts**; the page's order was corrected. **Test > Run a test** of the flow `reports/count-appointments` succeeded (`by_hand` 2 ms, `count` 199 ms).
- Console tab run in Sandbox: a script `ext31/count-rows` with **Step name** "Count rows", **Icon** Table, **Group** "Reports", **A step may hand it** **A table**, input field marked `"x-pick": "table"`, deployed; a flow with that step: the **Table** field offered every table of the workspace (Repository and Console ones, a draft marked "A draft, not yet deployed."), chose `clinics`, saved and deployed, **Run a test** succeeded. In the same flow made in `ext31-dev` with the console-made table `ext31-things`, **Deploy > This change only** was refused: "The bundle's manifests are not valid. ext31/count-flow (flow) count_rows, with tables 0: refers to "ext31-things", which is not a table in this repository." The page's refusal bullet now says a console table is refused too. Product fault: the step form offers console tables that a deploy refuses.
- Not run: 390 px and dark of the flow editor (another writer's screen).

## Phase 34, A7 run, 2026-11-24

Instance http://localhost:8712 (throwaway, lane a7's build, commit `d619bfbd` plus the working tree), Fernhill seeded. Terminal only.

- The flow and script deployed (`walk1`); the flow was not started (the earlier run of the TypeScript form in phase 31 is the same manifest).

## 0.8 (issue #160)

Steps 1 and 3 changed for the add-step picker and the script's typed input. Seen on a throwaway Fernhill instance (`http://localhost:8271`), 2026-11-30: the picker lists YOUR SCRIPTS first ("17 more. Type to find one.", then `agent/clinic-day` and the others by path), then FLOW, LOGIC, STARTS; a script step's **Input** is headed "What inventory/place-order takes" with **Field by field** and **One expression**. The rest of the page was not re-run.
