---
"@volvel/sdk": patch
---

### For tenant developers

- **A code app can filter by `has` without a type error.** `has` finds rows whose list-of-values column holds a value. The API always took it, but the `Filter` type of `@volvel/app` did not have it.
