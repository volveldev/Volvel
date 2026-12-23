---
"@volvel/sdk": patch
---

### For operators

- **An imported tenant no longer adds rows to a model's table twice.** This was about models that add rows on each run (`writeMode: append`) and run when their inputs change. After an import they ran once more, though nothing had changed. If you imported a tenant with an earlier version, ask its developers to look for rows that are twice in the tables of these models.
- **An export from an earlier version does not say what its models had read.** After you import such a file, each model that adds rows, and whose table and inputs have rows, waits. It does not start by itself for the rows that came with the import. The result of the import names these models. Make the export again after the update, if the first instance still runs: then only the models that Volvel is not sure of wait.
- **Stop all replicas of the earlier version before you clone, import or resume a copy.** An earlier version does not know which models must wait, so it can add their rows once more.
- **The last runs of each model are kept longer than other runs.** Volvel deletes old runs after 30 days, or after the period that you set. It now keeps the last run of each model, and the last one that succeeded, because they say what the model has already read.

### For tenant developers

- **A clone with data no longer adds rows to a model's table twice.** This is about models that add rows on each run (`writeMode: append`) and run when their inputs change. They ran once more in a clone, and also when their last run was older than the period that runs are kept. Look in the tables of these models for rows that are there twice, in three places: a clone that you made with data, a tenant that was imported, and a workspace where a model had not run for 30 days or more. To correct a table, use **Run a full refresh…** on its model, if the tables that it reads still hold all the rows.
- **A model that adds rows waits in a copy when Volvel does not know what it had read.** This happens when the model ran, or its inputs were written, while the clone or the export was made. The model says **Stale** and why. The result of the clone or the import names it. If rows are missing in its table, use **Run a full refresh…**. A plain run adds all the rows that the SELECT gives, also those that the table has already.
- **In older copies, check the models that add rows before you resume the triggers.** After the update, such a model waits in a clone with data, or in an imported tenant, if it has had no good run there. Volvel finds an old import in the audit log. If that part of the log is deleted already, the model does not wait, and can add its rows once more.
- **Run a full refresh… is now offered for each model that adds rows.** It is in the **Run** menu of the pipeline's page and of the model's editor. It makes the table again from the rows that the inputs hold now. Rows that the SELECT no longer gives are deleted, and you cannot get them back, so the console asks first and says how many rows the table has. It also says so before it runs a full refresh again. In the API, `rowsReplaced` in the answer to `check: true` is that number.
- **A model in a clone or an imported tenant no longer says "Never built" when its table has rows.** It now says **Fresh** or **Stale**.
- **The page of a derived table says when its model is behind.** Before, it said **Fresh** though an input had changed after the last run, and the model's own page said **Stale**. Now both say **Stale**.
