---
"@volvel/sdk": minor
---

### For tenant developers

- **The deploy review says what a model change does to its table.** Before you deploy drafts in the console, promote a version, or run `volvel deploy --preview`, each model that changes is listed with what changed in it (its SQL, write mode, merge key, rules), whether its table is rebuilt from scratch at its next run or carries on with the rows it holds, the columns added, changed or retired and what that means for those rows, and the models, apps, dashboards and saved queries that read it. A model whose table changes because a table it reads changed is listed too. The deploy's summary keeps the same list, as `models`.
- **It warns when a derived table's row rules are looser than an input's.** A model reads every row of the tables it reads, and its table has row rules of its own. When those are open while an input's are not, or rules while an input keeps each person to their own rows, or simply different, the review says to check them before deploying.
- **It says when a model's change costs rows.** Switching a model to replace says how many rows its next run drops. In an append or merge model, a new column and a column whose type changes are empty on the rows already there, and the review says how many. A column the SQL gives as `numeric` (what `avg` gives) is kept as a number, about 15 significant digits, and the review says so.
- **A merge key the rows repeat is refused with the values.** Changing a merge model's key to columns its rows already repeat is refused before anything is deployed, and the refusal names the first repeated values and how many rows hold each.
- **Saved queries now count as readers of the tables they read**, on a table's page and wherever the console says what uses a table.
- In the console, a refused deploy that names a model links to the model's editor.
