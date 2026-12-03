# Decision 0013: a derived table is a custom table that a model builds

Status: **proposed**, 2026-12-03. The owner accepts it.
Date: 2026-12-03.
Prompted by: #396, part of 0.10.0 (#412). Decision 0012 (#395) covers how a model's write is built. This record covers the table that the write goes to.

## Summary

A model's derived table is an ordinary custom table: the same catalog row, the same `ws_<workspace>` schema, the same `planTable` and `applyTable`, the same row rules and `data:read`, and the same query view. Two things make it different:

1. **The catalog says which model builds it.** Every path that writes rows for people or apps refuses it, in one place.
2. **Its columns come from its SELECT.** Postgres describes the rebuilt statement at deploy. The description becomes a `TableBody`, and `planTable` evolves the table from it, with one change for derived tables: a type change that is not a widening retires the old column and adds a new one, because the next run fills it again.

So export, import, promotion, dedicated databases, queries, dashboards, apps and scripts read derived tables with no new code. The few places that name the kind `table` learn the kind `model` too.

## Context

| Fact | Evidence |
| --- | --- |
| Every custom-table row write that people or apps make reaches one of four functions | `insertRows`, `updateRow`, `deleteRow`, `deleteRows` in `kernel/data/rows.ts:1208-1309` |
| Each of those writes gets its table from `describeTable`, which reads the whole catalog row | `rows.ts:73-106` |
| The data routes, the worker's `/data` (`ctx.table`, so `core/table-write` and form scripts too), page actions and the feedback widget all go through those four | `routes/data.ts:871,948,1076,1116`; `routes/worker.ts:1012-1049`; `kernel/pages/act.ts:554,579,595`; `kernel/apps/front.ts:1405` |
| There is no CSV import of rows and no assistant tool that writes rows | `routes/data.ts:986` is export only; `kernel/assistant/read-tools.ts` |
| Clone, import, the column default backfill and teardown write with their own SQL, and they should keep doing so | `tenancy/clone.ts:278`, `tenancy/import.ts:627`, `data/apply.ts:457`, `tenancy/tables.ts:503` |
| A column type maps one way, from table type to SQL | `data/apply.ts:25-39` |
| A column that leaves is retired. Only a widening changes a type, and any other type change is an issue | `data/plan.ts:314-322,369-373`; `COLUMN_WIDENINGS` in `packages/manifest/src/table.ts:37` |
| A column's name is unique among active columns only, so a retired `n` and an active `n` can both exist | `packages/db/migrations/0012_data.sql:59` |
| A resource that is renamed takes its table with it | `data/plan.ts:168-178` |
| The query path guesses result types from the values it returns, so it cannot be used for this | `kernel/data/query/run.ts:51-61` |

The checks below were run on the dev Postgres (18.6), against a copy of the platform's layout (a `ws_` table and a `q_` view with `security_invoker`), with a 19-column model SELECT parsed and rebuilt by `pgsql-parser`:

- `select * from (<rebuilt>) as m limit 0` returns every column's name and type OID in the driver's row description, in 1.9 ms. It plans the statement and does not run it. A division by zero that happens per row did not fire, and one that Postgres can fold to a constant fired at plan time. A missing column fails with `42703` and Postgres's own message.
- `PREPARE m AS <rebuilt>` followed by reading `pg_prepared_statements.result_types` (Postgres 16 and later) returns the same types in 1.4 ms, but no names.
- Neither one says whether a column can be null.
- Duplicate names come back as they are (`id`, `id`). An unnamed expression comes back as `?column?`.
- With a unique index on a merge key, `INSERT … ON CONFLICT` merged a key that held a null twice, giving 2 rows. With `NULLS NOT DISTINCT` it gave 1. A key repeated in one run failed the statement (`21000`).
- `INSERT … ON CONFLICT (key) DO UPDATE` kept each row's `id` across runs.

## Decision

### 1. The marker

- `data_table` gets a new column, `built_by text`: the path of the model that builds the table, or null for a custom table. It is added by a migration and to `CATALOG` in `packages/db/src/datastore.ts:43-80`, because a dedicated database has its own catalog and a test holds the two equal. It has no foreign key, as `resource_id` has none in a dedicated database.
- The model's apply sets it on every deploy, next to where `applyTable` already points the row at its resource (`data/apply.ts:208-214`). A renamed model therefore renames its mark too.
- `describeTable` copies it into `RowTarget` as `builtBy`. That costs no extra query.

### 2. One refusal

- `insertRows`, `updateRow`, `deleteRow` and `deleteRows` refuse a target with `builtBy`: **409**, code `derived_table`, *"Built by `x`. Change the model, not the rows."*
- `enterTable` (`kernel/data/enter.ts:79`) refuses a `write` the same way, so a data route stops before any file work in the `*KeepingFiles` wrappers.
- The runner writes with its own SQL (Decision 0012), as clone and import do, so it never goes through the guard. No flag on `DataScope` lets a caller through, because scripts and people build scopes.
- `volvel types` marks a derived table read-only, so a script that writes one fails when it is built, not when it runs.

### 3. Columns come from the SELECT

At deploy, in the deploy's transaction and in the tenant's data store, after the model's inputs are in place (models are applied in graph order, after tables), the platform runs `select * from (<rebuilt>) as m limit 0` and reads the row description.

| Postgres type | Column type |
| --- | --- |
| `int2`, `int4`, `int8` | `integer` |
| `float4`, `float8` | `number` |
| `numeric` (what `sum`, `avg` and a literal `1.5` give) | `number`, with a line in the deploy review (open question 1) |
| `text`, `varchar`, `bpchar`, `name`, and a bare `null` (which Postgres types as `text`) | `text` |
| `bool` | `boolean` |
| `timestamptz` | `timestamp` |
| `timestamp` without a time zone | refused: *"Say which time zone: `x AT TIME ZONE 'UTC'`."* |
| `date` | `date` |
| `json`, `jsonb` | `json` |
| `uuid` | `uuid` |
| anything else (arrays, `interval`, `bytea`, ranges) | refused, with a cast to suggest (`to_jsonb(x)`, `x::text`) |

- **Names**: each must match a column's name (`^[a-z][a-z0-9_]*$`). Three cases are refused, with the column's position: a name the SELECT does not give (`?column?`: *"Name it with AS"*), a name given twice, and `id`, `created_at` or `updated_at`, which are the table's own.
- **No column is required.** Nullability cannot be described. A column that must hold a value says so with a not-null test (#400).
- **No enum is inferred.** A text column stays text. A list of allowed values is a test.
- `reference` and `file` types are never inferred. A `uuid` column becomes a reference only when the model says so (section 5).

`PREPARE` with `result_types` was not chosen. It gives no names, so it would need a second step.

### 4. How the table evolves

The description becomes a `TableBody`, and `planTable` runs on it unchanged, with the model's resource ID:

- a new column gives `add_column`, and a column that is gone gives `retire_column`, which keeps its data;
- a type in `COLUMN_WIDENINGS` gives `widen_column`;
- **any other type change retires the old column and adds a new one under the same name**, with a new physical name (`n__2`), because a derived column's values come from the next run. `planTable` takes a `derived` flag for this, where today it reports an issue (`plan.ts:314-322`).

Replace models are filled again at their next run. For append and merge models, the deploy review says when an added or retyped column will be empty on the rows already there, or when the key changed and the table is rebuilt (#399, #407).

### 5. Keys, indexes and references

- **The merge key** gets a unique index `ux_<hash>` on its columns, which may be several, created `NULLS NOT DISTINCT`, so a null key merges. It is reconciled like `reconcileIndexes` (`apply.ts:1024`). When the key changes, the old index is dropped and the table is rebuilt.
- **Other indexes**: a model may declare `indexes`, in the same shape as a table, and they are reconciled by the same code.
- **References**: a model may say that a `uuid` column `references` a table, so pickers, `expanded` labels and row-rule paths work. The constraint is always `on delete set null`, so a derived table never stops a row of its inputs being deleted. Nothing may reference a derived table: its row IDs are not kept across a replace run. The validator (#398) refuses a reference to one.

### 6. Row rules

The model's `rules` field uses a table's policy shapes: `open`, `owner`, `rules`. It becomes the body's `policy`, `set_policy` applies it, and `checkRulePaths` checks it, all unchanged. The owner's warning when a derived table's rules are looser than an input's belongs to the deploy review (#407).

### 7. Names and renames

- A derived table's path is its model's path. `sales/daily.model.yaml` builds `sales/daily`. They are one node, and `data_table_name_idx` keeps a model from sharing a path with a custom table.
- A model renamed in a deploy keeps its key, so its table follows it with its rows (`plan.ts:168-178`). A model body may say `renamedFrom`, as a table's does. `suspectedRenames` (`execution/deploy.ts:998`) treats `model` as it treats `table`.
- A model that is removed retires its table, with the rows kept, as removing a table does. Its `built_by` is kept, so the table stays read-only if it comes back.

### 8. What carries derived tables

| Where | What it needs |
| --- | --- |
| Export (`tenancy/export.ts:318-348`) | Nothing. It writes catalog rows with `to_jsonb`, and resources by table, not by kind |
| Import (`tenancy/import.ts:628,835-874`) | Nothing for rows or the catalog. `restoreRules` reads indexes only from `kind = 'table'` (`import.ts:863`), so it reads models too |
| Dedicated databases (`data/stores.ts`) | The column in `CATALOG` (section 1). Moving a tenant is an export and an import |
| Promotion (`execution/promote.ts`) | Nothing beyond `model` in `KIND_ORDER` |
| Clone (`tenancy/clone.ts`) | `model` in `KIND_ORDER` (`execution/deploy.ts:1119`). An unlisted kind sorts first in a clone (`order()` gives -1), which would put models before the tables they read. Also add `model` to the `kind === "table"` check before `reconcileReferences` (`clone.ts:400`) |
| Query views (`data/query/views.ts:41-52`) | Nothing. They come from the catalog |

**A clone copies a derived table's rows, as it copies any table's.** It does not rebuild them. An append or merge table holds rows that its inputs no longer give (yesterday's snapshot, a row whose input is gone), so a rebuild would lose them. A replace table copied is the same as one rebuilt from the copied inputs. For the same reason, export and import carry the rows.

## Rejected

- **A separate catalog or a separate schema for derived tables.** Every reader (row API, query views, dashboards, export, clone) would need a second path. The spec's "the same code path must serve both cases" argues for one catalog.
- **Columns written by hand in the model.** They would drift from the SELECT, and the deploy would have to check them against a describe anyway.
- **Working out types from the parse tree.** That would mean writing Postgres's type resolution again.
- **The guard at each entry point.** Thirteen of the polish audit's findings were fixes made at one call site. The four primitives are the one place every path reaches.
- **Real foreign keys that block deletes.** An input's row could not be deleted while a derived row pointed at it, which would let a model stop people working.
- **Rebuilding on clone.** It loses append and merge history.

## Open for the owner

1. **`numeric`.** `sum(bigint)`, `avg()` and a literal `1.5` give `numeric`, and the platform has no exact decimal column. Recommended: map it to `number` (double precision) and show a line in the deploy review. The alternatives are to refuse it and ask for a cast, or to add a `decimal` column type, which every table would gain.
2. **Detaching.** Can a derived table whose model is removed be kept as an editable custom table? Recommended: not in 0.10. It stays retired and read-only.
3. **References from a derived table.** Recommended: allowed, always `set null`. The alternative is a mark in the catalog with no constraint, which `reconcileReferences` would have to skip.
