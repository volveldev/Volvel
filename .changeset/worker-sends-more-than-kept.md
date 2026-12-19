---
"@volvel/sdk": patch
---

### For operators

- **A secret near the end of a long message is masked whole.** The control plane masks the
  secret values in a failure's message and stack, and in the reason that a landing session is
  dropped. Then it cuts each text to 8,000, 32,000 and 2,000 characters, as before. A worker now
  sends twice those lengths. So the control plane masks a secret across the cut as one value.
- **Upgrade the control plane first.** A control plane older than this release refuses a
  failure's message of more than 8,000 characters. Before you upgrade the workers, upgrade the
  control plane. An older worker works with this control plane.
- **Process mode is for tenants whose code you write.** With `MANAGED_WORKERS=process`, the
  control plane starts workers without the worker host's system call filter and firewall. The
  documentation and `deploy/fly/README.md` now say this.

### For tenant developers

- **A secret near the end of a long message is masked whole.** This is true for the message
  and the stack that your script fails with. It is also true for a log line that is too large,
  which the worker cuts and sends again. Before this change, the first part of a secret across
  the 8,000th character was stored not masked.
