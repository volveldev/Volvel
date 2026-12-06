---
"@volvel/sdk": minor
---

### For tenant developers

- **A model or a query can turn JSON into rows and typed columns.** `jsonb_to_recordset` and
  `jsonb_to_record` (and their `json_` kin) are allowed, with a column list that types what comes
  out: `from "raw/orders" o cross join lateral jsonb_to_recordset(o.payload -> 'lines') as
  l(sku text, quantity int)`. The column list takes the types a value may be cast to, and nothing
  that reads the database's own catalog. `jsonb_path_match`, `jsonb_set_lax` and
  `json_strip_nulls` are allowed too.
- **A function in `FROM` is any function on the list**, with `LATERAL`, `WITH ORDINALITY` and
  `ROWS FROM`, as it already was in practice; the SQL reference now says so. So a table that keeps
  an API's answers as they came, one document in a `json` column, is flattened by a SQL model
  downstream, and a change in the API's shape is an edit to that model. A value that will not cast
  fails the run with Postgres's words and the value, and the table keeps the rows it had.
- **A code model lands an API's JSON as it comes, with no schema to write.** Declare its output as
  `raw()`, and each item its code gives becomes one row: the whole item in a `json` column,
  `payload`, and when it came, `received_at`. `raw({ key: "order_id", from: "id" })` also keeps the
  item's `id` as the text column `order_id`, so the model merges on it (`writeMode: merge`,
  `mergeKey: [order_id]`): a second run updates the orders it has and adds the new ones. An item
  that is not an object, or has no key, fails the run with its number and the field. A SQL model
  downstream flattens `payload`, as above.
- **Fernhill lands VetSupply's orders and flattens their lines.** `supplies/vetsupply_orders`
  (`platform/supplies/vetsupply_orders.model.ts` beside its `.model.yaml`) pages the stand-in's
  `GET /vetsupply/orders` on a worker; `supplies/order_lines` flattens each order's lines with
  `jsonb_to_recordset`. The setup runs both once in each workspace.
