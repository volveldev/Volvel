---
"@volvel/sdk": minor
---

### For tenant developers

- **`GET …/folders` gives the folders of a workspace, with their titles, for every kind.**
  A folder is a part of a path, such as `inventory` for `inventory/reorder`. Each folder in the
  answer has the title, the description, the icon and the order that its `folder.yaml` gives it.
  It also has the number of resources of each kind in it and under it, deployed and in drafts.
  Add `?kind=script,flow` to get only the folders that hold those kinds. Add `?drafts=true` to get
  the tree as it will be after you deploy your drafts.
- **`GET …/folders/<path>` gives one folder, with its sub-folders and its items in its order.**
  Each item has its kind, path, key and title. It also says which one manages it, the console or
  the repository, and what its draft changes. A folder that you moved answers at its old path for
  90 days, as a renamed resource does.
- **The answers show only what you can read.** A folder that holds nothing that you can read is
  not in the answer. The counts include only what you can read.
- **Each resource and each draft now has its `folder` and its `folderTitle`.** `GET …/resources`
  and the draft list give the folder that each one is in, and the title of that folder.
