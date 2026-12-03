---
"@volvel/sdk": patch
---

### For tenant developers

- **The assistant sends a smaller tool list each step.** Its tool schemas leave out the form
  keywords only the console uses (`x-order`, `x-pick`, `x-row-of`) and field titles, and the
  reading tools no longer repeat `workspace`: they read the workspace you are in, and you can
  still ask about another one by name. The assistant is not offered the built-in step scripts
  (`core/…`) or seed scripts (`setup/…`) to run, and reads runs with `read_run` and
  `read_flow_run` only. On Fernhill the list is about 18% smaller. MCP lists every tool as before.
