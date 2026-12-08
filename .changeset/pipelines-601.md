---
"@volvel/sdk": minor
---

### For tenant developers

- **The assistant sets up MySQL and SQL Server sources.** Ask it to connect a MySQL or SQL Server
  database and its card shows that database's own fields and default port. You type the password,
  client secret or certificate on the card, never in the chat. The card then says what the
  connection check found.
- **Its extract drafts say what the deploy review will say.** When the assistant drafts an
  extract, its card and its answer list the deploy review's notes on the copied columns, in the
  extract editor's words. For example, a time without a time zone is read as UTC unless
  `zones:` names its zone.
- **It says when it is waiting for a worker.** When the assistant reads a source that only a
  worker can reach, its line in the chat says which pool it is asking. If no worker of that pool
  is online, it says so once and doesn't ask again until you tell it a worker is running.
- **It won't try to change rows Volvel only reads.** For a MySQL or SQL Server source, or one that
  only a worker can reach, the assistant says why the rows can't be changed, in the words the
  source's page uses. It doesn't draft a script that would be refused.
- **It explains a change in a source that breaks an extract.** Ask why an extract failed, or what
  changed in a database. The assistant says what changed and when, which extract and models it
  breaks, and the fix, as the source's page says it. Its answer links to the extract, the models
  and the source's table.
