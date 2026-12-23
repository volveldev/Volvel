---
"@volvel/sdk": patch
---

### For operators

- **The console opens in a tenant that you still belong to.** Before, a person who was removed from
  the tenant they used last came back to "Nothing here" each time they opened the console. The same
  is now true for a tenant in which the person is suspended.
- **A suspended member reads that they are suspended.** The page now says so, and says to ask an
  administrator to resume them. Before, it said to ask for a role, and a new role does not help a
  suspended member.

### For tenant developers

- **The API has a new error code for a suspended member: `membership_suspended`.** Their request is
  still answered with 403, but the code is no longer `forbidden`. If your program looks for
  `forbidden`, make it look for both codes.
