---
"@volvel/sdk": patch
---

### For tenant developers

- **A dashboard no longer loses a change that could not be saved.** Before, if the connection was
  lost or the server refused a save, the dashboard editor said "Saved." and the change was gone
  when you left. Now the change stays on the page, and the editor says "Not saved" and why. It
  tries again by itself, up to five times. You can also press Ctrl+S (⌘S on a Mac) or select
  **Done**. If you leave with a change that is not saved, you are asked first.
