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
- **Restore gives a deleted rename back as a rename.** When you deleted the draft of a rename and
  restored it from **History**, it came back as a new resource, and a deploy made a second copy.
  Now it renames the same resource again. When another resource has that path by then, Volvel says
  so and changes nothing.
- **History shows the saves of one resource only.** It lists the saves of the resource that is at
  the path now, also from before a rename. A save from another path says which path it had. Before,
  it listed every save made at that path, and those can be of another resource.
