---
"@volvel/sdk": patch
---

### For operators

- **The audit log and the list of sessions show the whole IPv6 address of a member who signs in.** Before, the last half was zeros. All entries now show the address in the same way, without the port that some proxies add. Entries from before the upgrade do not change.
