---
"@volvel/sdk": minor
---

### For tenant developers

- **All resources is now the page of a folder.** The top of the workspace is at `resources`, and a
  folder is at `resources/f/<folder>`, such as `resources/f/inventory`. The page shows the
  folder's title, path and description, its sub-folders, and then its resources in one group for
  each kind. The search looks through the folder at any depth. The search and the kind filter stay
  in the address.
- **New starts things in the open folder.** **New** offers **Folder** first, then each kind that
  the console makes, and **Page** for a page of documentation. A new folder is a draft until you
  add something to it and deploy.
- **What a draft deletes or moves stays on the folder page, marked.** A sub-folder or a resource
  shows "Removing", or "Moving to" and its new path, in the words of the Deploy screen.
- **You can pin a folder in the palette.** On a folder's page, press Ctrl+K and select
  **Pin to the palette**.
- **A folder's ⋯ has the same actions everywhere.** On the folder page and in the folder tree of
  each kind's screen and in **Saved queries**, it offers **Edit details…**, **Edit icon…**,
  **Move…** and **Rename…**. **Open folder** on a kind's screen opens the folder page.
- **You can remove a folder's title and description.** Select **Remove title and description**.
  The folder's `folder.yaml` is deleted when you deploy, and what is in the folder stays.
- **You can delete a folder and everything in it.** Select **Delete folder and everything in it…**.
  The dialog lists each resource first, and you type the folder's path to confirm. It saves one
  set of drafts. A resource that your TypeScript defines stays, and the dialog says to delete it
  in the repository.
- **On the Deploy screen, a deleted folder is one group.** Its resources are under it.
  **Delete N drafts** on the group deletes all of its drafts, and each resource stays as it is
  deployed.
- **`GET …/folders/` answers the top of the workspace**, and `?deep=true` lists what is under a
  folder at any depth.
