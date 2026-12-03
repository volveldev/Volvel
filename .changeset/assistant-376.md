---
"@volvel/sdk": patch
---

### For tenant developers

- **The assistant drafts dashboards, apps, pages of documentation, saved queries, schedules and
  triggers, as well as flows, scripts and tables.** Ask it for a stock dashboard, a page for the
  front desk, a handbook page on returns or a nightly check, and it saves a draft by its path,
  the same draft the editor saves, with the same checks. It still never deploys, and drafts
  nothing in a production workspace. Someone who may write only apps, or only documentation, can
  have it draft those alone.
- **The card says what a draft will do once it is deployed, when that reaches outside:** a
  schedule that starts runs on its own, a webhook or form at a public address, page actions that
  run scripts or change rows, an app or documentation site anyone can open without signing in.
  The assistant never reads or says a webhook's address or secret.
- **Apply works in more editors.** With the dashboard, the app's pages, the page of
  documentation, the saved query, the schedule or the trigger open, **Apply** puts the change in
  the editor as one step to undo. A page of documentation and a saved query keep it unsaved until
  you press **Save**.
- The assistant's three draft tools are now one, `draft_resource`, which makes each request it
  sends smaller.
