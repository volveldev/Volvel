---
"@volvel/sdk": patch
---

### For operators

- **Two control planes have been run under load, and broken.** With one of two machines killed,
  8 of about 140,000 requests failed and the 3 scripts running on it failed; restarting each in
  turn, as a deploy does, lost no run. The figures, and what can and cannot be claimed about
  availability, are on the sizing page.
