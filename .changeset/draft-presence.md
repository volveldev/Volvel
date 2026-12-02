---
"@volvel/sdk": minor
---

### For tenant developers

- **Every editor shows who else is in the draft, the assistant included.** Beside the save state
  of the flow, script, table, query, app, dashboard, page and settings editors, a quiet line says
  "Maya Brooks is editing", "Amara Okafor is viewing", "You have this flow open in another tab",
  or "Devi Shah's assistant is reading this flow", then "…is preparing a change to this flow"
  while its change waits for Devi, then nothing once he decides it. It updates live, says nothing
  when you are alone, and is announced to screen readers only when someone comes, goes or starts
  doing something else. Only people who may read the draft see it, and only
  by name. Someone who closes the tab is gone at once; a tab that stops answering is gone within
  30 seconds.
- **The assistant's change to a flow someone has open waits for Apply.** When the flow is open in
  its editor, by someone else or in another tab of yours, **Do it** is refused with who has it
  open (`draft_open`), and nothing is saved behind them. With the flow open in the tab you chat
  in, the card offers **Apply**, which lays the change on the editor as one step to undo, and the
  editor saves it.

### For operators

- **Presence needs no table and no setting.** Each replica holds who is in which draft in memory
  for a few seconds, and the replicas share it on the Postgres channel the run event stream
  already listens on. `GET`, `PUT` and `DELETE /tenants/:t/workspaces/:w/presence/*` are new, and
  the tenant stream sends a `presence` event (`{k, w, p}`, never who) to callers who may read the
  workspace's drafts.
