---
"@volvel/sdk": patch
---

### For tenant developers

- **A new draft no longer replaces a resource that a deploy brings.** This was about a new draft at
  the old path of a renamed resource, for example `orders`. It has a key with a number, such as
  `orders-2`. When the repository then brought a new resource at the path `orders-2`, the **Deploy**
  screen showed the draft as a change of that resource. The deploy of the draft put it in the place
  of that resource. The same happened when you renamed a new draft before its first deploy, and the
  repository brought a resource at the first path. Now the draft stays a new resource. It gets the
  next free key, and its history stays with it.
  When you push a new draft, rename it and then pull, you now get both: the resource from the
  repository at the first path, and your draft at the new one.
