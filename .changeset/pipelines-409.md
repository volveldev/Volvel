---
"@volvel/sdk": minor
---

### For tenant developers

- **The assistant drafts models.** Ask it for a model and it saves a draft, the same one the model editor saves, with the check every deploy runs. Its card shows the model's file with the SQL, how it writes its derived table ("Merges on sku.", "Replaces all rows.") and what reads that table. A model a deploy would refuse is still saved as a draft, and the card says the first problem, on its line and column of the SQL. With the model open in its editor, the change lands there by **Apply**, and you keep it with **Save**. The assistant can also propose deleting a model: its derived table and rows stay.
- **The assistant says where a number comes from.** Ask where a table's figures come from, and it reads which model builds the table, the model's SQL and the tables it reads, and follows them back. It also says what reads a table: models, apps, dashboards, queries and scripts. A model's SQL is shown only to someone who may read the workspace's resources.
- **An editor says your assistant once.** When the assistant worked on the same draft from two of your chats, an editor's header said "The assistant is preparing a change to this model." twice. It says it once.
