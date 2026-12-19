---
"@volvel/sdk": minor
---

### For tenant developers

- **`volvel pull` writes files only inside the repository.** It does not write a file whose path
  goes out of the repository or out of the folder that you pull into. It also does not write
  through a link to a place outside them. Instead, `volvel pull` lists the file with "is not a
  path inside the repository, so it was not written".
- **A resource's file in a bundle is a path inside the repository.** The path of `source.file`
  goes from the root of the repository, with `/` between its folders. A deploy refuses a path
  with an empty folder name, or with a `\` or a `:`. It also refuses a path that starts with `/`.
  A name in the path cannot start with `.`, as `..` and `.git` do. A path in `git~1`,
  `node_modules`, `dist` or `build` is refused too. The same rule applies to `entry` and
  `resources` in `volvel.yaml`. A bundle that `volvel build` makes already follows this rule.
- **A resource that has a file outside these paths stays in the console's folder.** A resource
  of the workspace can have such a file from an earlier deploy or from a tenant import.
  `volvel pull` and Git sync write that resource in the console's folder, and a deploy from the
  console keeps it there.
- **A secret value under a key such as `constructor` is masked.** A schema can mark the values of
  an object as secret with `additionalProperties`. Then every key of the object is masked, also a
  key that has the name of a built-in property of JavaScript objects. The run's texts mask the
  value too.
