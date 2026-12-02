---
"@volvel/sdk": patch
---

### For tenant developers

- **The app builder no longer says someone else saved your app when nobody did.** Changes made
  while a save was still on its way, or opening the publish check during one, sent a second save
  beside the first. The server refused it as someone else's, the builder showed "Someone else saved
  this app", and Publish stayed off until the page was reloaded. The builder now saves one change
  after another, as the other editors do.
