---
"@volvel/sdk": patch
---

### For tenant developers

- **Volvel now refuses a JSON Schema whose check does not end, at save.** Such a schema checks the
  same value again before it goes into a property or an item, such as `{"$ref": "#"}` or `{"anyOf":
  [{"$ref": "#"}]}`. Volvel names the place in the schema. A schema that refers to itself through a
  property or an item, such as a tree, works as before.
- **A `$ref` must name a part of the same schema.** Volvel accepts `"#"`, `"#/$defs/<name>"`, and
  `"#<name>"` for an `$anchor`. Each of these can also start with the schema's own `$id`. When you
  save a schema, Volvel refuses a `$ref` to another document, or to a part that is not there.
- **Volvel also refuses `$dynamicRef`, `$recursiveRef`, and an `$id` below the top of a schema.** If
  a deployed schema uses a form that Volvel now refuses, a value checked against it gives a problem.
- **When a schema check cannot finish, you get a problem that names the field, not an error.** One
  cause is a value nested too deeply for a schema that refers to itself. Another cause is a schema
  in a deployed bundle that does not compile.
- **An expression can now read a name such as `valueOf` or `constructor`.** Every JavaScript object
  has these names, and before, the check of an expression stopped with an error on them. Now Volvel
  checks them like any other name, as a field or a step. If no such field or step is there, a
  problem says so.

### For operators

- **An import refuses a damaged list of contents with a reason.** This is a `manifest.json` that is
  not an object, or that has no list of files. The import gives its usual words, such as "The
  export's list of contents cannot be read.", and not an internal error.
