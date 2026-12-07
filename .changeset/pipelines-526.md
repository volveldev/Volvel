---
"@volvel/sdk": minor
---

### For tenant developers

- **Write a code model in the console.** New model asks what it is written in: SQL, or Code.
  Code opens the model editor with TypeScript that declares its `output` and yields a row, in
  the same code editor as a script. Saving reads the output's columns from the code, with the
  script editor's "Reading the schema from your code…", and the model's columns follow. Its
  settings are a SQL model's (how it writes, its key, what starts it, tests, who sees its rows),
  with the tables its code reads, and what it runs with on a worker: connections, secrets,
  variables, data sources, its pool, time limit, memory and retries, the fields a script has.
- **Preview a code model before you deploy it.** Preview, or Ctrl+Enter (⌘↵) in the code, runs
  the saved draft on a worker of the model's pool and shows its rows in the table's columns and
  its log. It says beside the button, and asks the first time you preview a model: "Preview runs
  your code on a worker. Its calls to outside services are really made, as in a run. Nothing is
  written to any table." It stops at 100 rows or 60 seconds (the model's limit if lower) and says
  so. When it fails it says how: no worker of the pool came in 30 seconds, a row that does not
  match the output (its number and field), the code threw (with its stack and a way to its line),
  the time or memory limit, or a newer preview took its place.
- **A code model on the pipeline graph** is a model card with a code mark, its declared reads drawn
  as its inputs. Its drawer and the list view say "Code model". A code model kept in the
  repository opens read-only, with its code as it was deployed.
- **The preview API says why a preview ended.** `GET …/model-previews/:id` has `failure`: its
  `code` (`no_worker`, `replaced`, `timed_out`, `out_of_memory`, `output`, `code_failed`, …), its
  words, and for code that threw, its stack and where in the code. `GET …/models/graph` says
  `language: typescript` of a code model.
