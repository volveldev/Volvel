---
"@volvel/sdk": patch
---

### For tenant developers

- **The app builder keeps what you change while it saves an app for the first time.** On an
  app with no draft yet, a change made just after the first save (a second widget's phone
  setting, say) could be put back as it was a moment later, and its choice shown unchosen. The
  builder no longer reads the draft back over what you are editing.
