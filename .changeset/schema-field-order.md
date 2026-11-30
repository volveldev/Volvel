---
"@volvel/sdk": minor
---

### For tenant developers

- **A form's fields stay in the order you wrote them, after a deploy too.** A flow's by-hand
  start, a script's input and an event's payload used to come back in another order once
  deployed (`sku, item, line, clinic, …` for `line, clinic, sku, item, …`), in the form you fill
  to run them, in the field builder and in the publish form. An object schema now carries its
  order beside its properties, as `"x-order": ["line", "clinic", …]`, and every form draws its
  fields in that order, then any field it does not name.
- **You do not write `x-order` yourself.** `defineScript`, `defineEvent` and `trigger.manual`
  write it from the order of the zod object's keys, the field builder from the order of its rows,
  and a YAML file gets it when it is built, from the order of its lines. A file the console writes
  or `volvel pull` brings down has its fields in their order and no `x-order`. If you write one,
  it names only the schema's own properties, each once; a deploy that names another is refused
  with its path.
- **Redeploy to put old forms back in order.** What was deployed before keeps drawing as it did
  until it is deployed again.
