---
"@volvel/sdk": patch
---

### For tenant developers

- **An admin removed while their own change waited is refused as one who has left.** When two tenant admins remove or suspend each other at the same moment, one change goes through, and the other now answers 404 (no place in the tenant) or 401 (signed out), not 409 "that would leave the tenant with nobody who can change its access". The same holds for taking away a binding or a group membership: the change is judged by the caller's standing once it is its turn, so someone whose own access went first changes nothing. The tenant still always keeps one admin.
