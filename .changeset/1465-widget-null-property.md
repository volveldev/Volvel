---
"@volvel/sdk": patch
---

### For tenant developers

- **A deploy names the property of a widget's config that is not a schema.** An example is
  `target: null` in `config.properties`. Before, the deploy and the check before it answered
  "Internal Server Error" (500), and `volvel build` stopped with a `TypeError`. Now each of them
  names the widget and the property.
