---
"@volvel/sdk": patch
---

### For tenant developers

- **The Deploy screen says "Not set up here" only of what is not set up.** Before a deploy, the console put
  every warning under these words and said that a run would fail. That is true for a connection, a
  secret, a variable or a data source that the workspace does not have yet. Other warnings, such as
  one about a folder's page, now have a heading of their own. In the API, a warning about something
  that is not set up has `notSetUp: true`.
