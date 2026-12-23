---
title: Land an API's JSON and flatten it
description: Write a code model that keeps each item an API gives whole, as JSON, merged on its key, and a SQL model that flattens it into typed columns, so that a change in the API's shape is an edit to the SQL.
subjects: [models, pipelines, connections, sql]
since: "0.11"
---

## Land an API's JSON and flatten it

By the end you have two models in the pipeline `supplies`. `supplies/vetsupply_orders` is a code model: it pages Fernhill's supplier's API on a worker and keeps each order as the API gave it, one order a row. `supplies/order_lines` is a SQL model that turns each order's lines into rows with typed columns. Nothing of the order's shape is written in the code, so a field the supplier adds is an edit to the SQL model.

## Before you start

- A tenant repository you can build and deploy, and a dev workspace. This page uses Fernhill (`--tenant fernhill --workspace sandbox`), whose seed sets up the connection `supplier` to the VetSupply stand-in. `GET /orders` there answers pages of orders, `{ data, next_page }`, each order with its `lines` and its `delivery` nested.
- `@volvel/sdk` in the repository: a code model is TypeScript.
- A worker for the workspace. The code runs on the tenant's worker; with none running, the run waits for one.
- To deploy: `bundle:write` and `deployment:write`. To run: `model_run:write`.

## Land the answers as they come

:::steps
1. Make `platform/supplies/vetsupply_orders.model.yaml`. A code model's file says what is not code: the connection it uses, how it writes, its notes and tests.

   ```yaml title=platform/supplies/vetsupply_orders.model.yaml
   schemaVersion: 1
   body:
     language: typescript
     description: "VetSupply's orders as its API gives them, one order a row: the whole order in payload, merged on the order's ID."
     uses:
       connections:
         - supplier
     writeMode: merge
     mergeKey:
       - order_id
     tests:
       - type: not_null
         column: order_id
   ```

2. Beside it, the code, `platform/supplies/vetsupply_orders.model.ts`:

   ```ts title=platform/supplies/vetsupply_orders.model.ts
   import { raw, type ScriptContext } from "@volvel/sdk";

   export const output = raw({ key: "order_id", from: "id" });

   interface OrdersPage {
     data: Record<string, unknown>[];
     next_page: number | null;
   }

   /** Every order, a page of 200 at a time, oldest change first. */
   export default async function* (ctx: ScriptContext) {
     const api = await ctx.connection("supplier");
     let page: number | null = 1;
     while (page !== null) {
       const answer = (
         await api.get("/orders", { query: { page, per_page: 200 } })
       ).json() as OrdersPage;
       yield* answer.data;
       page = answer.next_page;
     }
   }
   ```

   - `output = raw(...)` says the rows are the items as they come: each item the code yields becomes one row, the whole item in the `json` column `payload`, and when it came in `received_at`.
   - `key: "order_id", from: "id"` also keeps the item's `id` as the text column `order_id`. A table has an `id` of its own, so the key takes another name. The file's `mergeKey` names it, so a second run updates the orders the table has and adds the new ones.
   - The default export yields the items. Here it pages the API until `next_page` is empty.
3. Build. `volvel build` reads the code's output and lists the model:

   ```bash
   volvel build
   ```
:::

## Flatten it in SQL

:::steps
1. Make `platform/supplies/order_lines.model.yaml`:

   ```yaml title=platform/supplies/order_lines.model.yaml
   schemaVersion: 1
   body:
     description: "Each line of each VetSupply order, flattened from the orders as the API gave them."
     sql: |
       select o.order_id,
           lower(replace(o.payload ->> 'account', 'FERNHILL-', '')) as clinic,
           o.payload ->> 'status' as status,
           (o.payload ->> 'placed_at')::timestamptz as placed_at,
           (o.payload #>> '{delivery,eta}')::date as eta,
           l.sku,
           l.quantity,
           l.unit_price_cents,
           l.quantity * l.unit_price_cents as line_cents
         from "supplies/vetsupply_orders" o
         cross join lateral jsonb_to_recordset(o.payload -> 'lines')
           as l(sku text, quantity integer, unit_price_cents integer)
     tests:
       - type: not_null
         column: order_id
       - type: not_null
         column: sku
   ```

   - `->>` takes a field as text, and `#>>` a field inside another. A cast (`::date`) types it.
   - `jsonb_to_recordset` turns the array `lines` into rows, with the column list after `as` giving each field its type. `cross join lateral` runs it once for each order. `jsonb_array_elements` gives each element as JSON instead, when the fields are read one by one.
   - The model reads the code model's table by its path, so it runs after it.

   In the console's SQL editor, `jsonb_to_recordset` and the other functions that give rows are offered after `from`, `join` and `lateral`: below the tables after `from` and `join`, and first after `lateral`, which a table never follows.
2. Deploy, then run the code model with what reads it:

   ```bash
   volvel deploy --tenant fernhill --workspace sandbox
   volvel run supplies/vetsupply_orders --downstream --tenant fernhill --workspace sandbox
   ```

   ```text
   Pipeline run 01a24e2e-0c24-7283-a072-7550e63adbe3: 2 models: supplies/vetsupply_orders, supplies/order_lines.
   supplies/vetsupply_orders: succeeded. 185 inserted, 0 updated, 0 deleted.
   supplies/order_lines: succeeded. 377 inserted, 0 updated, 0 deleted.
   Succeeded.
   ```

   The numbers depend on the orders the stand-in has: 180 from its start, and those placed since.
:::

## The result

`supplies/vetsupply_orders` holds one row for each order, with the order whole in `payload`. `supplies/order_lines` holds one row for each line, with typed columns. Run the pair again and the orders merge on `order_id`: an order is never repeated, and one that changed is updated. When the supplier adds a field, add it to the SQL model and deploy; the code and the rows it landed stay as they are.

The run's page shows what the code logged and how many rows it gave, and, when it fails, where in the code.

## If it does not work

- **A value that will not cast.** The run fails with Postgres's words and the value, and the table keeps the rows it had: `Postgres refused the write: invalid input syntax for type integer: "FERNHILL-NORTHSIDE". Nothing was written.` The message names the value, not the row. Find the rows with a query of the landed table, in the console's SQL editor or a model's **Preview**:

  ```sql
  select order_id, payload ->> 'account' as account
    from "supplies/vetsupply_orders"
    where not (payload ->> 'account') ~ '^[0-9]+$'
  ```

  Then change the cast, or leave the rows out with a `where`.
- **A text with the character `\u0000` in it.** Postgres cannot keep it in a `json` column, so the run fails and nothing is written: `A value the run gave does not fit its column (chunk 1, line 1): unsupported Unicode escape sequence.` Take it out of the item in the code, before the item is yielded.
- **An item that is not an object, or has no `id`.** The run fails, naming the item's number and the field, and nothing is written.
- **`id` as a column of the flattened model.** A derived table has an `id` of its own, so a SELECT that names a column `id` is refused. Name it `order_id`.
- **The run waits.** A code model's run says **Waiting for a worker** until one takes its code. It fails after 10 minutes with no connected worker that runs code. After 30 minutes behind busy workers, the workspace's failure alert is sent once, and the page of the run says why it waits.

See [Models in detail](../../reference/pipelines/models-in-detail#code-models) for what a code model's run does, and [the model kind](../../reference/kinds/model) for its fields.
