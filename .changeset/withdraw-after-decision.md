---
"@volvel/sdk": patch
---

### For operators

- **A promotion request that is promoted stays promoted.** Before, if its author withdrew the request at the moment that someone promoted it, the request said "withdrawn", but production had changed. Now the withdrawal is refused, and the request says "promoted".
