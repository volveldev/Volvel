---
"@volvel/sdk": patch
---

### For tenant developers

- **The assistant changes part of a flow or a table, not the whole of it.** To retitle a step, remove one or add a connection or a column, it now sends only that change, so a small edit to a large flow costs a fraction of the tokens it did and leaves the rest untouched. The card shows the same diff as before, and **Do it** saves the change over the draft you saw: if someone saved the draft since, it is refused as before, and nothing is saved. A new flow or table, or a large rewrite, is still sent whole.
