# Fernhill Veterinary Group

A complete, hypothetical customer of the platform, built to vet the console, the apps and the agent surface against something that looks like real work.

Fernhill runs three clinics in Portland, Oregon: Northside, Riverside and Hilltop. Every clinic keeps Pacific time, and Hilltop is closed on Saturdays. Money is kept in cents and shown in dollars. On the platform it has:

| What | Where it lives | Who uses it |
| --- | --- | --- |
| **Front desk**: today's board, booking, client look-up, stock, callbacks. A custom React app | `apps/front-desk` | Front-desk staff: end users in their clinic's group |
| **Pet portal**: pets, visits, booking and invoices. A custom React app | `apps/pet-portal` | Pet owners: end users with a `client_id` attribute |
| **Clinic performance**: money, visits and stock. Built from widgets, with no code | `src/apps.ts` (`screens/performance`) | Practice managers: members of the tenant |
| **Clinic operations**: the day, visits, money, pets and owners, stock, callbacks. Built from widgets, and uses every widget, page kind and feature of the app builder (see below) | `src/operations.ts` (`screens/operations`, query `reports/vet-workload`) | Practice managers: members of the tenant |
| **Clinic load**: a gauge of one clinic's visits today against what it can take. A widget of the tenant's own, drawn in a sandboxed frame | `src/widgets/clinic-load/` (`x/clinic-load`: `widget.ts`, `view.tsx`, `fixture.json`), placed on Clinic operations' Visits page and on the sandbox dashboard `boards/clinic-visits` | Anyone who can read the page |
| **Integrations**: TextLine (SMS), VetSupply (stock orders), PayFern (signed payment webhook) | `platform/*.connection.yaml`, `platform/payments/`, `stand-ins/` | Scripts and flows |
| **Old records**: the database of VetBase, the practice system Fernhill used before, as the data source `old-records` (see [The old records database](#the-old-records-database)) | `platform/old-records.data_source.yaml`, `setup/old-records.mjs` | Extracts, the data-source browser, the assistant |
| **Shared code for scripts and apps**: lists, visit lengths, status words, dollars, and Pacific clock time | `src/constants.ts`, `src/time.ts` (no imports, so apps can use them) | Both |
| **Flows**: invoice and thank-you text after a visit; reorder with a manager's approval; weekly chasing of unpaid invoices; public registration form | `platform/**/*.flow.yaml`, `*.schedule.yaml`, `*.trigger.yaml`; their scripts in `src/scripts.ts` | Event, schedule, webhook and form triggers |
| **Phone assistant**: an AI agent connected over MCP with a service account's key | `platform/access/agent-*.binding.yaml`, `setup/agent.mjs` | The `phone-assistant` service account |
| **Revenue pipeline**: two models that keep the money current. `revenue/daily_by_clinic` merges each clinic's invoices for each day (on `day` and `clinic`), on the hour, with tests that its clinics are the three; `revenue/clinic_summary` reads it and gives each clinic's totals to date | `platform/revenue/*.model.yaml` | Practice managers. The rows keep the invoices' rule: someone in a clinic's group sees only that clinic's |
| **VetBase pipeline**: the old records' visits, copied on a worker and counted by day. `vetbase/visits` is an extract of VetBase's `visit` table: it reads only the visits changed since the last copy (`incremental` by `updated_at`, renamed `changed_at`, looking back a day), merges them on `visit_no`, and reads VetBase's times as Los Angeles time (`zones`), nightly at 2:00. `vetbase/daily_visits` counts each clinic's visits a day and what they were billed, in cents; it reads only recent days (`incremental` by `day`) and is partitioned by month, so a run rewrites whole months, and a month is rebuilt with a backfill. A SQL test, `completed_not_over_visits`, holds each run to a rule: a day's completed visits are never more than its visits | `platform/vetbase/*.model.yaml` | Practice managers. The daily counts keep the revenue pipeline's rule: someone in a clinic's group sees only that clinic's |
| **Clinic hours, kept as history**: `practice/clinic_hours` keeps every version of each clinic's opening hours (`writeMode: history` on the clinic's code, tracking `opens`, `closes` and `saturday_closes`), so the hours on any day can be looked up: `valid_from`, `valid_to` and `is_current` say when each held | `platform/practice/clinic_hours.model.yaml` | Anyone who reads `clinics` |
| **Supplies pipeline**: VetSupply's orders, landed as its API gives them and flattened in SQL. `supplies/vetsupply_orders` is a code model that pages `GET /vetsupply/orders` on a worker and keeps each order whole in a `json` column (`output: raw({ key: "order_id", from: "id" })`), merged on `order_id`; `supplies/order_lines` flattens each order's lines with `jsonb_to_recordset` into typed columns | `platform/supplies/vetsupply_orders.model.ts` and `.model.yaml`, `platform/supplies/order_lines.model.yaml` | Practice managers. A field VetSupply adds is an edit to the SQL model, not to the code |

Who sees what is decided by the tables' rules, not by the apps. Front-desk staff see their own clinic's rows. Owners see their own. Managers, as tenant members, see everything. The same tables serve all three apps.

## The tables

- **A display column on each.** It is what stands for a row where another table points to it: a clinic and a client by `name`, a visit, an invoice and an order by `number`. Pet names and stock items repeat, so `pets` and `inventory` each have a `label` that tells their rows apart: "Biscuit (George Lewis)", "Canine DHPP vaccine, Northside".
- **Enums for closed sets.** A visit's `status` and `reason`, an invoice's, an order's, a registration's and a visit request's `status`, `species`, and a stock line's `category`. Each is picked from a list in Add row, in filters and in a start form.
- **References for links.** Every `clinic` (and a client's `home_clinic`) points to a row of `clinics`, and a pet, a visit and an invoice point to their `client`. A visit points to its `pet`, an invoice to its `appointment`, an order to its stock `line`, a visit request to its `pet`. A visit no longer copies the pet's name or species: its `pet` shows them. A reference shows the row's display ("Northside", "George Lewis"), a page filter on one offers those names, and a search through one finds them. A filter's link names a clinic by its `code`, which is unique and stays the same when the rows are made again: `f.clinic="riverside"`. The pages that search visits and invoices also follow `client` to search the client's code (`client.code`, through a join). Clinic operations keeps its callbacks and its stock together by clinic (`groupRows`), under each clinic's name.
- **What the rules read.** A rule compares a column of the row a reference points to with the person. A clinic's end-user group is named by its code (`northside`), and the rules read `clinic.code` (a client's, `home_clinic.code`) `in: groups`. A pet owner's `client_id` attribute holds their client code (`C-1001`), and the rules read `client.code`. A visit request keeps no client of its own: its rule follows two references, `pet.client.code`.
- **Codes where a row cannot be pointed to.** Scripts, events and the agent name a clinic by its code (`northside`), as people say it, and a script finds the clinic's row by it. The public registration form asks for a clinic's code, and its flow finds the row before it writes the registration. The apps' **Reorder** button runs `inventory/reorder-line`, which says the line is low with its clinic's code, so the reorder flow starts as the stock check starts it.

## What is YAML, and what is code

Fernhill is YAML first. Of its 103 resources, 71 are files under `platform/` (tables, events, variables, connections, a data source, roles, bindings, schedules, triggers, flows, a query, seven models (an extract, a history, and one in TypeScript beside its YAML among them), the theme, the console's apps) and 25 are `define*` calls in `src/`. The tables are typed in scripts by name: `ctx.table("appointments")` is typed by `.platform/volvel-env.d.ts`, which `volvel build` writes, and a code app types its tables with `table<TableOf<"pets">>("pets")` from `@volvel/sdk`.

What stays code, and why:

- **Scripts** (18, `src/scripts.ts`, `src/seed.ts`): they run.
- **Code apps** `front-desk` and `pet-portal` (`src/apps.ts`): an app made of files has its source in the repository, and its definition says where.
- **Interfaces** `screens/performance`, `screens/operations` and `screens/my-account` (`src/apps.ts`, `src/operations.ts`): built from helper functions that make families of widgets (`invoiceValue`, `at`, `visitsBy`, a spread of shared fields). Written out they would be thousands of repeated lines, and the helpers are the point of the example: composition is what YAML cannot do.

Where YAML could not share a value, it is written out where it is used: the `front-desk` group and `phone-assistant` account in the bindings, and the clinic codes in the reorder flow and the registration form, which `src/constants.ts` shares with the scripts and apps.

The suppliers tables, the query and dashboard, and the docs sites that `setup/setup.mjs` makes in the sandbox are the console's own, as before. A deploy of this repository to that workspace leaves them alone.

## Run it

You need an instance (the control plane, with workers) and its first operator's sign-in.

```sh
pnpm install
pnpm build                                        # the CLI and the SDK this uses
node examples/fernhill/stand-ins/server.mjs &     # TextLine and VetSupply on :4020
cd examples/fernhill
VOLVEL_URL=http://localhost:8080 node setup/setup.mjs          # --reset to start over
```

`setup.mjs` does what Fernhill's people would do:

1. The operator creates the tenant and opens access to set it up.
2. Four members and sixty locums (`locum.01` to `locum.60`, no role, so the members list has a second page), "Practice managers" and "Billing" groups (Billing: Rowan Ellis and Devi Shah; with the practice managers they may mark an invoice paid), two workspaces (`clinics` in production, `sandbox` in dev), end-user groups and front-desk accounts.
3. Connects TextLine and VetSupply in both workspaces and stores PayFern's signing secret. Makes the old records database, if it is not there, and binds it in both workspaces as the data source `old-records` (see below).
4. Maya deploys the repository with the CLI (it carries roles and bindings, and a deploy that changes who holds what needs a role that may), and promotes it.
5. Seeds six weeks of history in Clinics: about 2,900 visits and 2,100 invoices. The sandbox gets a smaller group (six clients a clinic) over eight weeks, so the builder's charts have a few weeks of lines and bars to draw.
6. Plays out a morning:
   - a stock check starts reorders, four of which wait for a manager
   - TextLine has an outage that fails a run, then the reminders go out
   - today's first visits are checked in, seen and invoiced
   - PayFern sends two good payments, one for the wrong amount, and one with a bad signature
   - unpaid invoices are chased
   Then Maya runs the revenue pipeline in both workspaces, with what reads it, so its two derived tables hold the morning's invoices, and the supplies pipeline, so VetSupply's orders are landed and their lines flattened. The supplies pipeline's code model runs on a worker: with none running, its run waits for one. Where `old-records` is bound, Maya copies VetBase's visits and counts them by day (the first run of each reads every row), then backfills May 2023, which rebuilds that month's partition of the daily counts. Last, she runs the clinic hours' history, which opens a version for each clinic.
7. In the sandbox, makes two tables of the console's own: `suppliers` (220 rows, shown by their `name`, so the picker has more than the first 50 to search) and `supplier_contacts`, whose `supplier` column refers to it. Adds Sam Reyes, a doc writer in the sandbox.
   Also made by Maya in the sandbox: a query `reports/visits-by-clinic`, the dashboard `boards/clinic-visits` over it, and two docs sites, `rota` and `supplies` ("Fernhill rota guide", "Fernhill supplies guide"), with feedback off.
8. Registers `fernhill.localhost` to serve the portal and every app, uploads the logo, and ends operator access.

Sign-ins and addresses are written to `.platform/demo.json`. Every account's password is `fernhill-demo-2026`.

| Who | Sign in as | Opens |
| --- | --- | --- |
| Practice owner | `maya.brooks@fernhill.example` (console) | The console; Clinic performance through "Staff sign-in" |
| Practice manager | `rowan.ellis@fernhill.example` (console) | Approvals |
| Developer | `devi.shah@fernhill.example` (console) | The sandbox, deploys |
| Doc writer | `sam.reyes@fernhill.example` (console) | The sandbox's documentation; deploys pages, sites and the workspace's feedback table (`docs-feedback`) |
| Front desk, Northside | `jess.morgan@fernhill.example` (portal) | `/apps/fernhill/clinics/front-desk/` |
| Front desk, Riverside, Hilltop | `omar.haddad@…`, `lena.fischer@…` | the same app, their own clinic's rows |
| Pet owner | `george.lewis@example.net` (portal) | `/apps/fernhill/clinics/pet-portal/` |
| Everything on one hostname | — | `http://fernhill.localhost:8080/` |

The stand-ins page at `http://127.0.0.1:4020/` shows every text and supplier order the platform sent. `GET /vetsupply/orders` (with VetSupply's token) lists the orders as JSON pages, for a model to land: 180 orders from September to November 2026, the same on every start, then those placed since. It takes `page`, `per_page` (50, at most 200) and `updated_since` (an ISO time), lists the oldest change first, and answers `{ data, page, per_page, total, next_page }`; each order has its `lines` and its `delivery` nested.

## The old records database

Before the platform, Fernhill ran on VetBase, a practice-management system, from 2019 until it moved in mid-2023. Its database is kept, read only, as the data source `old-records`, for extracts to read. `setup/old-records.mjs` makes it and says what is in it:

| Table | Rows | What it holds |
| --- | --- | --- |
| `cust` | 620 | Clients: `cust_no`, `surname` (in capitals), `given_name`, `phone`, `email` (often empty), `town`, `branch` (`NTH`, `RIV`, `HIL`), `active_yn`, `opened_on`, and `last_modified` |
| `animal` | 913 | Pets: `animal_no`, `cust_no`, `name`, `species` (`CANINE`, `FELINE`, `RABBIT`, `AVIAN`, `OTHER`), `breed`, `born_on`, `weight_kg` (`numeric(5,2)`), `deceased_yn` |
| `visit` | 3,207 | Visits from March 2019 to June 2023: `visit_no`, `animal_no`, `branch`, `seen_at`, `vet_code`, `reason_cd`, `notes`, `fee_amt` (`numeric(9,2)`, dollars), `status` (`C` complete, `X` canceled, `N` no-show), `updated_at` |
| `payment` | 2,815 | Payments against visits: `pay_no`, `visit_no`, `paid_at`, `amount` (`numeric(9,2)`, dollars), `method` (`CARD`, `CASH`, `CHQ`), `ref`, `updated_at` |

It is VetBase's, not the platform's: its own names, money in `numeric` dollars where the platform keeps cents, and times as `timestamp without time zone` in the clinics' Pacific time. `updated_at` (on `visit` and `payment`, and `last_modified` on `cust`) moves when a row was corrected, sometimes long after the visit, so an incremental extract has late rows to find. The rows are the same on every machine.

How the seed makes and binds it:

- **Where.** In the Postgres of the dev stack (`localhost:54329`), as a database of its own, `old_records`, beside the instance's. `OLD_RECORDS_ADMIN_URL` names another server, as a role that may create databases and roles; `OLD_RECORDS_FOR_INSTANCE` is that server's `host:port` as the instance reaches it, when not the same (on a Compose install, where `127.0.0.1` is the container itself).
- **Once.** A database already made at this version is left as it was, whatever ran against it; copies of Fernhill seeded side by side wait for each other. To have it made again, drop it: `drop database old_records`.
- **Read only, with its own role.** `old_records_reader`, password `vetbase-read-2019`, may connect to it and read its tables, and its sessions are read-only. No other role may connect to it, besides its owner (the role that made it) and superusers.
- **Bound in both workspaces.** The repository declares `old-records` (`platform/old-records.data_source.yaml`), and the seed binds it in Clinics and the sandbox to that database as `old_records_reader`, then checks it. The assistant's scripted turn "Connect the old records database" points at the same database, so in a seeded Fernhill its card changes the binding to the address it has.
- **An instance elsewhere.** When `VOLVEL_URL` is not this machine (the Fly test instance), a Postgres here is not one the instance reaches, and the seed skips the binding unless `OLD_RECORDS_ADMIN_URL` is set: it says so, and `old-records` stays **Not set up here**. `demo.json` has `oldRecords: null` then, and the address and rows otherwise. Without the binding, the sandbox, a dev workspace, still takes the whole repository, and the deploy warns that `old-records` is not set up there; Clinics, the production workspace, refuses the promotion until it is, so the seed stops there and says to set `OLD_RECORDS_ADMIN_URL`.
- **Workers read it.** An extract's deploy and its runs read the source on the tenant's worker, not the instance. A worker started beside a local instance (`MANAGED_WORKERS=process`) reaches it through the instance's own `EGRESS_ALLOW` (the dev stack's `.env.example` allows `127.0.0.0/8`); a worker host reaches a private address only when `WORKER_SOURCE_ALLOW` names it.

## Talk to it as the agent

```sh
node setup/agent.mjs list
node setup/agent.mjs call run_agent__find_client '{"query":"Biscuit"}'
node setup/agent.mjs call run_agent__clinic_day '{"clinic":"northside"}'
node setup/agent.mjs call list_approvals '{}'
```

The agent is offered exactly the scripts and the flow it is bound to (`platform/access/agent-*.binding.yaml`), and the run and approval tools.

## A walk through it, to vet the UI

1. **Console as Maya.**
   - The tenant overview shows four approvals waiting and the hostname to check.
   - The Clinics overview shows two failed runs. Open them:
     - The reminder run failed during TextLine's outage. Find the log line.
     - The PayFern payment for the wrong amount was refused by the script.
2. **Triggers.** Pause the hourly reminders in production, then resume them.
3. **Approvals, as Rowan.** Approve a stock order. The order appears at `http://127.0.0.1:4020/`.
   - Or on Clinic performance's **Stock** page: the **Approvals** widget is a queue of the same orders. Approve one, reject another with a reason, and the next opens. Devi (Billing) is not a manager and does not see it; the widget is for those who may read approvals, and the buttons are theirs only if the step names them.
4. **Front desk as Jess, on a phone.** Check a patient in, move them to the exam room, finish the visit. Then:
   - The invoice appears for the owner, and the thank-you text at the stand-ins page.
   - Then book a visit: only free times are offered, in Pacific time.
5. **Front desk as Omar.** He sees none of Northside's visits.
6. **Pet portal as George.** Book a visit for his dog from the free times (Hilltop is closed on Saturdays), and see his unpaid invoices in dollars.
7. **Clinic performance**, through "Staff sign-in" on the portal as Maya. Try the bars: Search invoices, Clinic, Issued and Status on Money; the tabs on Visits; the folded orders and the Reorder and Count stock buttons on Stock; and Mark paid, Edit and Void on an invoice.
8. **The public form** at the portal's registration address (Operate → Triggers) lands in the front desk's Callbacks.
9. **Ship a change as Devi.** Change the reminder text in `src/scripts.ts` and deploy it to the sandbox. Devi may deploy but not change roles or bindings, so this works because the change leaves them as they are:

   ```sh
   VOLVEL_URL=… VOLVEL_TOKEN=<Devi's key> node ../../packages/cli/dist/bin.js deploy --tenant fernhill --workspace sandbox
   ```

   Then, as Maya, review it in Release and promote it. Repository scripts are read-only in the console's editor.

8. **Clinic operations**, through "Staff sign-in" at `/apps/fernhill/clinics/operations/` as Maya. Open a visit, check it in, press an invoice and mark it paid. Then sign in as Devi (Billing): **Void** is greyed with "Only Practice managers can do this".

## Clinic operations: what it uses

The app is one `defineInterface` in `src/operations.ts`: 6 pages in the menu and 11 that open on a record or over a page (17 of the 20 allowed; no page has more than 30 widgets). It adds no table, script or flow. Its one resource of its own is the saved query `reports/vet-workload`, because a saved query is a data source and no table stood in for it. `packages/cli/src/operations-example.test.ts` checks that it is valid and that every registered widget, page kind, page size and chart type is used in it, so a widget added later is either put here or that test says so.

### Pages

| Feature | Where |
| --- | --- |
| Page (in the menu), with an icon | Today (`house`), Visits (`calendar`), Money (`banknote`), Pets and owners (`paw-print`), Stock (`boxes`), Callbacks (`inbox`) |
| Help topic | Visits (`desk-booking`) and Money (`desk-invoices`) show a Help button |
| Record page (its own address, `/pet/<id>`) | Pet, opened from a pet card |
| Side sheet, three sizes | Owner (small), Visit (medium), Invoice (large) |
| Modal, every size | Take a visit request and Edit invoice (small), Add a callback, New invoice and Count stock (medium), Reorder stock (extra large), Visit sheet (full) |
| Filters, the open sheet or modal and the open tab are in the address | `?f.vet=…`, `?sheet=visit&record=…`, `?modal=day-sheet`, `?tab.views=owners` |

### Widgets

| Widget and option | Where |
| --- | --- |
| Table: badges, currency, dates, `align`, `width: fixed`, `sortable`, `total`, `phone: false`, `hidden`, `as: bar`, `rowHeight`, `stripes`, `empty`, `pageSize`, `select` (several rows), `buttons`, `rowActions`, `rowClick` | Money (Invoices: total, select, buttons, four row actions), Today (compact, `phone: false`, empty text), Visits (stripes, `hidden` notes, total of minutes, `width: fixed` on the reason), Stock (`as: bar`, stripes) |
| Rows grouped under headings: by day, by month, by a choice | Today (Visits, by day), Visits (Every visit, latest day first), a pet's record page (Visits, by month), Pets (Handle with care, by species) |
| Table over a saved query | Visits, "Vets" |
| List, `list` and `cards`, the title / subtitle / right / badge places, row actions, `rowClick` | Pets (cards), Handle with care (list), Waiting room (cards with a row action), Owner sheet |
| Stat: caption, format, `compare` with delta `percent` and `absolute`, `goodWhen` up and down, `trendBy`, `click` | Today, Money |
| Goal (`core/goal`): a fixed amount, `goalFrom` a column, `percent`, `reached`, `bands`, `goodWhen` | Money (This month), Stock (On the shelves) |
| Chart, every type | Pie and horizontal bar (Visits, Status and reason), area and line (Over time), stacked bars and heatmap (Where and who), scatter and a bar over a saved query (How long), line (Money), bars (Money, Stock grouped), horizontal bars (Money by vet, Breeds seen) |
| Chart options: `horizontal`, `bars` stacked and grouped, `order` biggest / smallest / label, `fillGaps`, `compare`, `smooth`, `points`, `values`, `axisTitles`, `colors` theme / cool / warm / mono, `legend` auto / shown / hidden, `x`, `y`, number formats | Spread over the charts above |
| Pivot: `shade`, `rowTotals`, `columnTotals`, `cellClick` | Visits (Clinic by status), Money (Month by clinic), Stock (Category by clinic) |
| Text, every look: plain, note, warning, tip | Callbacks (plain), Money (note), the Hilltop, invoice and pet banners (warning), Today (tip) |
| Markdown components: alert, steps, tabs, details, term, kbd, field | Money (an alert for managers, `:term` for status), Today (steps and kbd in the tip; "About this app": tabs, a fold, `::field`) |
| Button: `tone`, `icon`, `full`, `place` | Callbacks (Add a callback, main, right), Pet (Take a visit request, full) |
| Action group: `lineUp` left / right, `showUpTo` with the rest under ⋯, `place`, icons, tones | Today (left, four buttons, one under ⋯), Stock (right), Invoice and Visit sheets (left) |
| Record detail: `heading`, `status`, `statusBadges`, `figure`, sections, `across` 1 / 2 / 3, `edit` in place, `actions` | Invoice sheet (figure, badges), Visit sheet, Pet (3 across, edit in place), Callbacks (the chosen row, with its own action), Owner (1 across) |
| Form, create and edit: sections, `help`, `required`, `initial` today and a fixed value, `submitLabel`, a submit with steps | New invoice, Edit invoice, Take a visit request (today, required), Add a callback (a fixed value), Pet ("Update the record") |
| Section: `look` card and plain, `folds`, `folded`, a subtitle | Today (Right now, card, folds), Stock (Orders to VetSupply, starts folded) |
| Tabs: `look` pills and underline, `remember`, `opensFirst` | Visits and Stock (pills, remembered), Money and Pets (underline) |
| Search and filter: every type (search, choice read from a table, choice from a list, date range, text, number), `sit: button`, `reset` | Visits (all six), Today (behind a button), Money (two date ranges, one for the goal) |
| Approvals: `look` rows / cards / queue, `fields` (one hidden), `opens`, `decided`, `askWhy`, `confirm`, `advance`, labels, `empty`, `whose` mine and all | Stock, the three tabs |

### Data

| Feature | Where |
| --- | --- |
| Visual query: filters, group by, every measure (count, count distinct, sum, avg, min, max), every bucket (day, week, month, quarter, year), sort, limit | Money and Visits |
| Joins | Money (invoices by the vet of their visit), Pets (visits by the pet's breed) |
| Operators `eq`, `ne`, `gt`, `gte`, `lte`, `in`, `is_null`, `not_null`, `last`, `between` | Money's stats, Stock's "Nearly out", Today, Handle with care |
| A date range bound to data, and to a saved query's parameters (`from`, `to`) | Visits |
| Saved query | `reports/vet-workload`: Visits ("Visits for each vet", "Vets") |
| The record the page opened on (`this`), and a column of it in a condition | Every sheet and record page; Visit ("This pet's visits"), Owner ("Their pets"), Pet |
| `selected` (the row chosen in a table) | Callbacks |
| Approvals source | Stock |

### Actions and rules

| Feature | Where |
| --- | --- |
| Steps `open` (each page kind, with and without a record), `close`, `update`, `create`, `delete`, `message` (success and info), `confirm` (with questions: long text, number), `flow`, `script`, `narrow`, `rows` | `open`: tables and cards; `close`: Visit sheet; `update`: Mark paid, Void, Mark called; `create`: the forms; `delete`: Remove a callback; `flow`: Reorder, Chase unpaid invoices; `script`: Check in and the other moves, Text the owner; `narrow`: a bar or a pivot cell sets a filter; `rows`: a stat, a slice or a point shows the rows behind it |
| Events `rowClick`, `pointClick`, `cellClick`, `click` | Tables and lists; charts; pivots; stats and buttons |
| "Can be pressed when" | Each move of a visit; Mark paid; Mark called; Reorder (`is_not`); Text the owner (two conditions) |
| "Who can run it" (`runBy`) | Mark paid (managers and Billing), Void, Chase unpaid invoices and Remove a callback (managers). Greyed with "Only Practice managers can do this", and refused by the server |
| "Show when": a field of the record, the person's group, a record exists, a field is not empty | Invoice sheet (unpaid, with a record), Money (the managers' note), Pet (the alert banner) |
| Visible to groups (`seenBy`) | Money ("Largest invoice": managers and Billing), Today (the Hilltop banner: managers) |
| Bulk actions | Money's Invoices and Callbacks: select rows, then a row action runs on each |
| An action's `done` text | Callbacks, the chosen row's Mark called |

### Smaller screens

| Feature | Where |
| --- | --- |
| Tablet by hand | Today's four stats, two to a row |
| Phone by hand | Money's goal comes first on a phone |
| Narrow `hide`, `full`, `stack` | Money's "By clinic" hidden; Visits' pivot full; Today's waiting room and Stock's two lower widgets stacked |
| Priority | Money's "Largest invoice" and Today's Hilltop banner sink below the rest |
| A table as a list on a phone | Every table (`phone: false` drops a column from the list) |

### Left out, and why

- Action group `lineUp: "spread"`: across a page twelve columns wide its buttons are too far apart to read as one toolbar.
- **Form steps (a wizard).** The Form widget has no steps: sections are its only grouping.
- **`initial: me`** (a field starting as the person filling it in). It needs a text column that holds a person, and no Fernhill table has one. Adding a column only to show it was not worth it.
- **The `own` source** (the user's own row, by email). It is for end users, and this app is for members, who are not clients. `screens/my-account` ("My details") uses it.
- **The SQL source.** SQL is written on dashboards, not on an app's pages.
- **List `picture`.** No table has a column holding a picture's address.
- **Stat `delta: points`.** Points suit a figure that is already a percentage, and no stat here is one. Percent notation likewise.
- **Table column `as: delta` and `text`; "pinned" columns.** A delta column needs a column that holds a change. The table has no pinned columns.
- **Detail fields `hidden`, `as: badge` and `badges`.** The detail's status chip does it (`statusBadges`).
- **Pivot `totals`.** Older than `rowTotals` and `columnTotals`, which win.
- **Condition tests `gte`, `lt` and `contains`**, and the operators `lt` and `contains`: they have the same shape as the ones used.
- **Question types `text`, `date` and `choice`** on a confirmation: long text and number are used here; `screens/my-account` uses the others.
- **Tabs `remember: false`, Section `look: plain` with `folds: false`**: the defaults.

## What phase 23 walks here

`e2e/phase-23.spec.ts` uses the sandbox's `suppliers` and `supplier_contacts`, and Sam. By hand:

- **Tables.** Open `supplier_contacts` in the sandbox: the rows are the one scroller, with the header pinned. Open the row, and type `Veterinary Supply` or a number such as `219` in `supplier`: the picker asks the server, shows 50 and says "Type to find more".
- **Release, as Maya.** One list of deploys with "Activate this version", and "Not yet run here" for bundles never run.
- **Documentation, as Sam.** Write a page, publish a folder as a site that asks for feedback, and deploy: the workspace's one feedback table, `docs-feedback`, is drafted with it the first time, and a second site only changes itself. A table of any other kind is refused.

The tables, the query, the dashboard and the two sites are the console's own, so a CLI deploy of this repository to the sandbox removes them. Run `setup.mjs --reset` to bring them back.

## What phase 24 walks here

`e2e/phase-24.spec.ts` makes its own queries, dashboards and sites under names of its own. By hand, in the sandbox:

- **A rename follows.** As Maya, open Queries, choose `reports/visits-by-clinic`, **Name and path**, and change the path. The dialog lists "Visits by clinic" as a dashboard saved as a draft with the new path. Save, and the dashboard is a draft too. Deploy both: the dashboard still shows its rows. Discard instead, and both drafts go.
- **A repository dashboard** says "Names `old`, now `new`: change it in the repository" once its query's alias has run out. Fernhill's repository has no dashboard over a console query, so this is covered by the control plane's tests.
- **One feedback table, as Sam.** In Documentation, turn on page feedback for "Fernhill rota guide": the dialog says it makes the table `docs-feedback`. Deploy. Turn it on for "Fernhill supplies guide": the dialog says only the site changes. Answer a page in each: the two sites' answers are rows of one table, told apart by `site_key`.
- **A data source's page** fills the window, as a table's rows do (bind one with `E2E_SOURCE_URL` in the browser tests, or in Data sources).
- **A reference by name.** Make a table with a reference column to `supplier_contacts`, which names no display column and has no `name` or `title`: its grid shows each contact by its first text column, `contact`, not by an ID. `suppliers` names `name`, so it was always shown by name.


## Findings from building it, and what became of them

Building Fernhill and using it as its people and its agent turned up these problems. All of them are fixed, except the last two, which are this example's to solve.

**Security**

- **Fixed: an agent could decide approvals reserved for others.** Over MCP, `decide_approval` ignored a step's approvers, and `list_approvals` showed those steps. Both now check approvers, as the console's route does.

**The SDK**

- **Fixed: required columns were typed as nullable.** A required column with a default was also demanded on insert.
- **Fixed: `step.approval()` takes `approvers`.**
- **Fixed: one `find()`.** It returns rows in scripts and in apps. Apps page with `table().page()`, and `totalOf()` reads an aggregate.
- **Constants shared with apps:** an app imports from a repository file that imports nothing. Here that is `src/constants.ts` and `src/time.ts`.

**Flows**

- **Fixed: a clock in expressions.** `now` is a timestamp, and `string(timestamp)` writes ISO 8601.
- **Fixed: a loop can carry on.** `step.foreach({ continueOnError: true })` makes a failed item `{ error }` in the output.
- **Fixed: a manual trigger declares its input.** It is `trigger.manual({ input: zodSchema })`. A start is checked against it, from the API and from MCP.
- **Fixed: build errors no longer cascade** when two resources share a path.

**MCP**

- **Fixed: what connecting needs is said.** It takes `workspace:read`. The routes and the console's Agent access screen say so.
- **Fixed: a failed run is an error result.** It comes with `structuredContent`.
- **Fixed: formats read as words.** "must be a date and time in ISO 8601, such as …" replaces the raw pattern.
- **Fixed: tools are lean and typed.** Schemas drop `$schema`, restated patterns and safe-integer bounds. Run tools advertise an `outputSchema`, and flow tools take their manual trigger's input.
- **Fixed: retries are safe.** Run and flow tools take an `idempotencyKey`.

**The console and the no-code apps**

- **Fixed: values have formats.** Fields, figures and charts take `format: { style: "currency", currency: "USD", minorUnits: true }`.
- **Fixed: a figure shows its title once.**
- **Fixed: a value page filter lists the column's values.**
- **Fixed: approvals say what they are about.** The list shows the first fields of each step's detail.
- **Fixed: the tenant overview counts only hostnames that need looking at.** That is one whose last check failed, or one not serving yet.
- **Fixed: recent changes and the audit log read in words.**
- **Fixed: a trigger that has not fired says "Not fired yet".** Runs started by hand are not counted.
- **Not a flaw: a widget can narrow its own rows.** `widget.filter` was already there; the first version of this example did not use it.

**The UI kit, for custom apps**

- **Fixed: icons.** They come from `@volvel/ui/icons`.
- **Fixed: missing pieces.** There are now `SegmentedControl`, `Card` (since phase 16, `Panel`), `Avatar`, `Skeleton` and `DateStepper`, and `Button` takes `href`.
- **Fixed: `PageShell` suits apps that switch screens in the browser.** Its navigation takes `onSelect`, and it takes `width="full"`.
- **Fixed: `DateField` takes `timeZone`.**
- **Fixed: `logoUrl()` is null when there is no logo.**
- **Fixed: `useSession()` gives groups and attributes.** That is how the front desk knows its clinic and the portal knows its client.
- **Not a flaw: charts load only when one draws.**

**End users**

- **Fixed: a group of end users takes any one-line name,** as a group of members does: `Front desk`.

**Left to this example**

- **Owners could not see free times.** `appointments/free-times` now lists them without showing anyone's visits, and both apps book from it.
- **One namespace for every kind.** An app and a table still cannot share a path. That is by design: a path names one resource in a workspace.
