---
"@volvel/sdk": patch
---

### For tenant developers

- **The assistant makes, changes, shares and deletes your own dashboards.** Ask it to make a dashboard, or to change, share or delete one of yours, in the workspace you have open. A new or changed dashboard waits on a card that shows what changes, and is checked as the dashboard editor saves it. In **Auto** it is saved by itself, and **Undo** puts it back while nobody saved it since: a dashboard of yours keeps no earlier versions. Sharing or stopping sharing always waits on a card, in Auto too, and the card names who sees it now and who will. Deleting always waits too, and its card says it cannot be undone. It works only on your own dashboards, needs `dashboard:write` and your own sign-in, and the audit log says it was done via the AI assistant.
