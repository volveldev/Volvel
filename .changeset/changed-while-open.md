---
"@volvel/sdk": patch
---

- **An app that changed while it was open says to reload.** Before, a form whose page a deploy
  removed said only that the page was not found. What you typed stays in the form. The message tells
  you to copy it before you reload.
- **An old link to a page that was removed from an app says so.** The first page of the app opens, as
  before, with a short notice above it.
- **A console tab that was open during an upgrade says that Volvel was updated, with Reload.** Before,
  it showed a technical sentence, and **Try again** did not help. If you have changes that are not
  saved, **Reload** asks first.
