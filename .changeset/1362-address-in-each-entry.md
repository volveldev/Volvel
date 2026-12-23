---
"@volvel/sdk": patch
---

### For operators

- **More entries of the audit log say from which address the caller came.** These entries had no address before:
  - A sign-in that was refused because the account is disabled, or because passwords are turned off for the organization.
  - A sign-in with a provider that was finished in another browser.
  - A recovery code that was used.
  - A member's change of their own name or password.
  - The bundle that Volvel builds when someone saves the draft of a script.

  Entries from before the upgrade do not change.
