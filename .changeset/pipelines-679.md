---
"@volvel/sdk": patch
---

### For tenant developers

- **The model editor is a workbench, and its settings read as sentences.** The SQL sits in the
  same workbench as Queries, with Preview, Columns, Tests and Access as tabs under it. Beside it, a
  rail says how the model updates, when it runs, what it reads and what reads it, and who sees its
  rows, each in a sentence; its pencil opens that part's settings, whose foot names the keys of the
  file it writes. A model's description is edited where it is read, under its name. **Run** offers
  to run it alone, what it reads then it, or it and what reads it, and says what each run will
  rewrite before it starts. **Deploy draft** deploys this model's draft alone.
- **Changes are saved on their own.** The model editor has no Save button: each change is saved to
  the draft a moment later, the header says **Saving…**, and a save that fails says **Not saved**
  with **Retry**. ⌘S still saves at once.
- **Source is now File.** It shows the model's file with its path; a code model shows both of its
  files. An old `?view=source` link opens it.
- **One thin bar for what the repository owns.** The model, flow, query, dashboard, script,
  resource, table and app editors say it in one line, "Read-only. The repository owns this …",
  with **Take over…**, which asks first in three lines. A flow, a query, a dashboard or a resource
  the repository defines is now read only until it is taken over, instead of being taken over by
  the first save.
