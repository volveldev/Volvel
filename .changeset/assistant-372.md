---
"@volvel/sdk": patch
---

### For tenant developers

- **What the assistant reads costs fewer tokens.** On Fernhill:
  - Reading a flow, script or table gives its draft when one waits, otherwise what is deployed, and
    says whether the two differ. Before, it gave both. A flow with a draft is about half the size.
    The assistant can ask for what is deployed, or read one step of a flow or one column of a
    table. JSON Schema boilerplate (`$schema`, patterns that only restate a format, and the
    largest-integer bounds) is left out, so the assistant no longer copies it into drafts.
  - Rows come 10 at a time unless the assistant asks for more. `created_at` and `updated_at` are
    left out unless it names them. A reference gives the display of the row it points to, with
    its ID, when you may read that row.
  - A flow run is summed up: each step's state, a for-each's items counted, and the failed and
    waiting steps in full. The assistant reads one step, or one item, when it needs more. A run
    of 100 items went from about 23 KB to under 1 KB.
  - Run and flow run lists give 20 runs unless the assistant asks for up to 50, and each run is
    shorter. A flow run gives its state only, not a status as well.
