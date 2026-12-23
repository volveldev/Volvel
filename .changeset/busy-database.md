---
"@volvel/sdk": patch
---

### For operators

- **When the database is busy, a request gets the answer "busy" and not an internal error.** Volvel
  waits a short time for a free database connection. If none came free in that time, some requests
  got the status 500. They now get 503 with the code `busy` and a `retry-after` header, as the
  other requests already did.
