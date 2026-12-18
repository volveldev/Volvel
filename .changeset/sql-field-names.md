---
"@volvel/sdk": minor
---

### For tenant developers

- **A query refuses a name after a value in brackets.** Volvel now refuses `(details).name` and `(x).lower` in a query. Write a column after its table, such as `l.id`, and read a JSON field with `->>`. For the fields of a function's rows, call the function in `FROM`, such as `jsonb_each(details) as e`, and use `e.key`.
- **A query names a column alone or after its table.** Volvel now refuses a column with a schema in front, such as `q.clinics.id`. Volvel also refuses a table followed by the name of a function that a query cannot call, such as `l.pg_typeof`. To read a column with such a name, write the name without its table.
- **A name after a function in `FROM` is one of its columns.** After `unnest(tags) as t`, write `t` alone for the value. To use `t.name`, name the columns, as in `unnest(tags) as t(tag)`, then `t.tag`. The columns that `jsonb_each` and `jsonb_array_elements` name, `key` and `value`, still work. `FROM` now takes only a function call, so Volvel refuses a value such as `cast('a' as text)` there.
- **A query refuses an operator with a schema in more places.** Volvel already refused `OPERATOR(public.+)` in an expression. Volvel now also refuses it in `ORDER BY … USING` and before `ANY`, `ALL` or a subquery. `OPERATOR(pg_catalog.<)` and an operator without a schema still work.
