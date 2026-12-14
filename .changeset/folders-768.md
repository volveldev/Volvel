---
"@volvel/sdk": minor
---

### For tenant developers

- **The documentation says how to organize a workspace in folders.** A new guide makes a folder,
  gives it a title, a description, an icon and an order, and puts resources in it. Each step is
  given for the console and for the repository.
- **The documentation says how to move a folder that holds scripts from TypeScript.** The console
  moves the folder. Then `volvel pull` lists each line of your code that says an old path, with
  the path and the key to write there. The Folders page now says what a move does.
- **The screen pages say what the folders add.** All resources shows the folder's page. Pipelines,
  a pipeline's page and lineage show a pipeline's title from its `folder.yaml`. Each screen that
  lists resources in folders says what the folder's **⋯** holds.
