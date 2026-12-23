---
"@volvel/sdk": patch
---

### For tenant developers

- **A day that does not exist, such as `2026-13-01`, is refused in words.** Before, a filter of a page with such a day answered 500. `volvel build` stopped with "Invalid time value" when a condition with `between` had one. Volvel now names the filter or the condition, and asks for a day as `YYYY-MM-DD`.
