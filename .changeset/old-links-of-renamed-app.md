---
"@volvel/sdk": patch
---

### For tenant developers

- **An app that you rename and then rename back opens again.** Before, a browser that knew the first
  rename went from one address to the other and showed "Redirected you too many times". This also
  helps a browser that still keeps the old redirect.
- **An old link to a renamed app works when it has a special character in it.** An example is the
  page of a record whose ID is an email address. Before, such a link said "Nothing here".
- **A hostname whose app is deleted has no "Go to the start" button.** Before, that button opened
  the same page again.
