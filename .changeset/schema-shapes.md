---
"@volvel/sdk": patch
---

### For tenant developers

- **A JSON Schema that is nested very deeply is now refused with a clear message.** A schema sits in a script, a connector, a flow or a widget. When one nests thousands of levels deep, the check for costly patterns now stops early. It says the schema is nested too deeply. Before, it failed with no clear reason. A schema a person writes never reaches this depth.
- **A schema written as `true` or `false` now reads correctly.** A field whose schema is `true` takes any value. A field whose schema is `false` takes no value. Volvel now turns each into a type. Before, such a schema, or one that points back to itself, stopped the tool that writes the types.
