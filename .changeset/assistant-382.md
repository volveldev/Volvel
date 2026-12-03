---
"@volvel/sdk": patch
---

### For tenant developers

- **The line under a reply says when the assistant read a data source**, such as "Read 10 rows of
  `invoices` in the data source `erp`", so a read of an outside database is never taken for one of
  the workspace's tables.
- **The Auto switch, and Auto allowed on the AI assistant screen, name everything Auto still asks
  about:** running, pausing, canceling, approving, sharing, binding and removing.
- **What the assistant sends each step is smaller, while it can do more.** On the Fernhill
  example, the tools alone were about 7,200 tokens a step in 0.9.0, and grew with each script and
  flow. In 0.9.1 the tools and the instructions together are about 6,000 tokens, and stay the same
  however many scripts and flows a workspace holds.
- The assistant's documentation says what each action needs and reaches, what it sends when it
  reads a data source or sets one up, and what the token changes mean for cost.
