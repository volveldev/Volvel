---
"@volvel/sdk": minor
---

### For tenant developers

- **`volvel pull` writes files only inside the repository.**
  It does not write a file whose path leads out of the repository, or out of the folder that you
  pull into. It also does not write through a link to a place outside them. It lists each such file
  with "is not a path inside the repository, so it was not written".
- **A deploy refuses a resource's file whose path is not a plain path in the repository.**
  The path in `source.file` starts at the root of the repository, with `/` between its folders. A
  path that starts with `/`, or that has an empty folder name, a `\` or a `:`, is refused. A name in
  the path cannot be `git~1` or start with `.`, as `..` and `.git` do.
- **A deploy also refuses a resource's file in `node_modules`, `dist` or `build`.**
  `volvel build` does not read these folders. A bundle that `volvel build` makes already follows all
  of these rules.
- **`entry` and `resources` in `volvel.yaml` must be paths inside the repository too.**
  A path that leads out with `..`, or that has a name that starts with `.`, is refused.
- **A resource whose file breaks these rules stays in the console's folder.**
  Such a file can come from an earlier deploy or from a tenant import. `volvel pull` and Git sync
  write the resource in the console's folder, and a deploy from the console keeps it there.
- **A secret value under a key such as `constructor` is now masked.**
  A schema can mark every value of an object as secret with `additionalProperties`. Then every key
  of the object is masked, also a key with the name of a built-in property of JavaScript objects.
  The run's texts mask the value too.
