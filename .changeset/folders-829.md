---
"@volvel/sdk": minor
---

### For tenant developers

- **After a folder moves in the console, `volvel pull` lists every line of your code that says an old path.**
  It lists the same lines as the move's review. A line can name a resource that your TypeScript
  defines, or a resource of the console, such as an event. If the pull keeps files, it lists the
  lines too.
- **`volvel pull` says when a file is at the old path of a moved resource.** It says
  `moved in the console to <new path>. Delete this file`. Run the pull again with `--force` to
  delete these files. If `--force` changes no kept file, the pull does not tell you to use it.
- **`volvel pull` does not keep the `folder.yaml` files of a docs folder.** Before, it listed them
  as `not in the console`.
