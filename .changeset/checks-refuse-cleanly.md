---
"@volvel/sdk": patch
---

### For tenant developers

- **A JSON Schema that refers back to itself is refused when you save it.** Some schemas check the same value again before they go into a property or an item, such as `{"$ref": "#"}` or `{"anyOf": [{"$ref": "#"}]}`. The check of such a schema does not end. Volvel now refuses the schema and names the place. A schema that refers to itself through a property or an item, such as a tree, works as before.
- **Some `$ref` forms are refused when you save a schema.** A `$ref` names a part of the same schema: `"#"`, `"#/$defs/<name>"`, or `"#<name>"` for an `$anchor`. Each of these can also start with the schema's own `$id`. Volvel refuses a `$ref` to another document, or to a part that is not there. Volvel also refuses `$dynamicRef`, `$recursiveRef` and an `$id` below the top of a schema. A deployed schema that uses one of them gives a problem when a value is checked against it.
- **A value that the schema check cannot finish is a problem, not an error.** Some values are nested too deeply for a schema that refers to itself. Some schemas in a deployed bundle do not compile. In both cases, the check now gives a problem that names the field.
- **An expression can read a name such as `valueOf` or `constructor`.** Every JavaScript object has these names. Before, the check of an expression stopped with an error on them. Now Volvel checks them like any other name. The name is a field or a step, or a problem says that it is not there.

### For operators

- **An import with a damaged list of contents is refused with a reason.** Some `manifest.json` files are not an object, or have no list of files. The import now refuses them with the usual words, such as "The export's list of contents cannot be read.", and not with an internal error.
