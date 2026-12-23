---
"@volvel/sdk": patch
---

### For operators

- **One tenant has one export at a time, also when the instance has several replicas.** Before, each replica counted only its own exports, so two replicas could export the same tenant at the same time. `EXPORTS_PER_TENANT` now applies to all replicas together. The next request gets the same 429 answer as before, on every replica. `EXPORTS_AT_ONCE` is still for each replica. Each export opens one more database connection until it ends.
