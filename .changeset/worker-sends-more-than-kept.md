---
"@volvel/sdk": patch
---

### For operators

- **A secret at the cut of a long message is now masked whole.**
  The control plane masks secret values in a failure's message and stack, and in the reason that a
  landing session was dropped. Then it cuts these texts to 8,000, 32,000 and 2,000 characters, as
  before. A worker now sends up to twice those lengths, so a secret across the cut is masked as one
  value.
- **Upgrade the control plane before the workers.**
  A control plane older than this release refuses a failure's message of more than 8,000 characters.
  An older worker works with this control plane.
- **Process mode is for tenants whose code you write.**
  With `MANAGED_WORKERS=process`, the control plane starts workers without the worker host's system
  call filter and firewall. The documentation and `deploy/fly/README.md` now say so.

### For tenant developers

- **A secret at the cut of a long message is now masked whole.**
  This is true for the message and the stack that your script fails with. It is also true for a log
  line so large that the worker cuts it and sends it again. Before, the first part of a secret
  across the 8,000th character was stored as plain text.
