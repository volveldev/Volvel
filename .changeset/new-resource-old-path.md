---
"@volvel/sdk": patch
---

### For tenant developers

- **A new resource at the old path of a renamed one no longer replaces it.** When you renamed a
  resource, and then made a new one with the old name, the deploy put the new one in the place of
  the renamed one. The rows of a renamed table were hidden. When the new resource was of another
  kind, the renamed one was deleted. Now you get two resources. The new one gets its own key, such
  as `orders-2`, because the renamed one keeps the key `orders`. Its file in the repository says
  that key.
- **Look at your drafts before the first deploy after this update.** A draft from before the update
  can still replace the renamed resource. You made such a draft as new, but the
  **Deploy** screen gives it the tag **Renamed**. Beside the tag is "from" and the path of another
  resource.
  Copy what you wrote in it. Press **Delete draft**, then make it again.
- **If a deploy replaced a renamed resource before, you can get it back.** Find the version before
  that deploy on the **Deploy** screen, and press **Roll back to this version**. We tried this with
  a script, a table and a model. Each came back, and so did the rows and the values of the table.
  The roll back also undoes every later deploy, and it takes away the new resource. Rows that were
  added to the new table stay in the old one, without their values in the new columns. When the new
  resource is of another kind, the roll back is refused. Then delete the new resource, deploy, and
  roll back again.
- **Restore gives a deleted rename back as a rename.** When you deleted the draft of a rename and
  restored it from **History**, it came back as a new resource, and a deploy made a second copy.
  Now it renames the same resource again. When another resource has that path by then, Volvel says
  so and changes nothing.
- **History shows the saves of one resource only.** It lists the saves of the resource that is at
  the path now, also from before a rename. A save from another path says which path it had. Before,
  it listed every save made at that path, and those can be of another resource.
