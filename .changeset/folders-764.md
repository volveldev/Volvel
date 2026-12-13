---
"@volvel/sdk": minor
---

### For tenant developers

- **The lists of each kind show the workspace's folders.** A folder is a part of a path: the
  script `inventory/check` is in the folder `inventory`. Each folder is a row, with its title, its
  path and how many items it holds. These lists show folders: Flows, Scripts, App Builder, Apps,
  Extensions, Tables, Queries, Data sources, Dashboards, Connections, Variables and Triggers. A
  folder that holds nothing of the list's kind is not shown. The items in no folder come last.
- **A folder opens and closes in place.** The folders are open at first. Click a folder's row to
  close it, or use the arrow keys: Right opens a folder, and Left closes it or goes to the folder
  above it. The address keeps the closed folders, so a reload or Back keeps them.
- **A search finds an item by the title of its folder too.** The list shows what the search finds
  in its folders, opened. Clear the search to see the folders as they were.
- **A folder's ⋯ menu has Open folder and New … here.** New … here starts a new item with the
  folder's path, such as **New script here**.
- **Pipelines shows sub-pipelines inside their parents.** A sub-pipeline is a row inside its
  parent's row, after the parent's models. Open the parent to see it. A pipeline with a title in
  its `folder.yaml` shows the title, with its path beside it.
