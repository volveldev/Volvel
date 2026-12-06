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
