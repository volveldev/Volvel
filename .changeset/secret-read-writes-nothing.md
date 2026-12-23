---
"@volvel/sdk": patch
---

### For operators

- **Volvel reads a secret without a write to the database.** Before, each read of a secret or a credential also tried to store a new key for the tenant. Now Volvel makes that key once, when it stores the first secret of the tenant.
