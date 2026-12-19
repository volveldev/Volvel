---
"@volvel/sdk": minor
---

### For tenant developers

- **A query refuses a field name after a value in brackets.**
  Volvel now refuses `(details).name` and `(x).lower` in a query. Write a column after its table,
  such as `l.id`, and read a JSON field with `->>`. For the fields of a function's rows, call the
  function in `FROM`, such as `jsonb_each(details) as e`, and use `e.key`.
- **A query names a column alone or after its table.**
  Volvel now refuses a column with a schema in front, such as `q.clinics.id`. It also refuses a
  table followed by the name of a function that a query cannot call, such as `l.pg_typeof`. To read
  a column with such a name, write the name without its table.
- **After a function in `FROM`, its name alone gives its value.**
  After `unnest(tags) as t`, write `t` for the value. To use a name after `t.`, name the columns, as
  in `unnest(tags) as t(tag)`, and then write `t.tag`. The columns `key` and `value` of `jsonb_each`
  and `jsonb_array_elements` still work.
- **`FROM` takes only a function call.**
  Volvel now refuses a value such as `cast('a' as text)` there.
- **A query refuses an operator with a schema in more places.**
  Volvel already refused `OPERATOR(public.+)` in an expression. Now it also refuses it in
  `ORDER BY … USING`, and before `ANY`, `ALL` or a subquery. `OPERATOR(pg_catalog.<)` and an
  operator without a schema still work.
