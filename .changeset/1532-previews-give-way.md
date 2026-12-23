---
"@volvel/sdk": patch
---

### For tenant developers

- **Every check before a deploy or a promotion waits at most 5 seconds for each lock it needs.** The
  check of drafts had no limit. The check of a deploy or a promotion had none for a tenant whose
  tables are in a database location. A long query on a table held such a check, and requests for that
  table waited behind it. The check now says "Another change to this workspace is in progress. Check
  again in a moment."
- **The screens that check drafts offer Check again when another change is in progress.** These are the
  release screen, the notice of a table's draft, and the panel under **Publish** in the app builder.
  In an editor, **This change only** says that the change was not deployed.
