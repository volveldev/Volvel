---
"@volvel/sdk": minor
---

### For tenant developers

- **The assistant answers questions about Volvel from Volvel's own documentation, and links to the page.** It searches the documentation this instance carries and reads the pages, then links to each one so it opens in the help panel beside your screen. A page that moved is found where it is now. On an instance without the documentation it says so.
- **The assistant knows which screen you are on.** With each message the console sends where you are: the workspace, the screen, the flow, script, table or run you have open, and the step selected in the flow editor. So "this step" means the one you are looking at. It never sends what the page holds (no field values, no rows, nothing you typed), and it gives the assistant no access you do not have. A message whose screen names another tenant's workspace, or a string over 300 characters, is refused.
- **What an editor has open can be pinned to the palette.** In the editor of a script, a flow, a table, an app, a connection, a variable, an event, a schedule, a trigger or a data source, ⌘K now offers to pin it, as the script and flow pages already did.
