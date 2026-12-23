---
"@volvel/sdk": patch
---

### For tenant developers

- **The check of an access release waits at most 5 seconds.** `volvel tenant plan` had no limit when
  another change held the tenant's access. It now says "Another change to this tenant's access is in
  progress. Check again in a moment."
- **The check of a deploy or a promotion has the same limit when the tenant's access is
  changing.** `volvel deploy --preview` then says only that another change is in progress. It does not
  say that the bundle cannot be deployed.
