---
"@volvel/sdk": minor
---

### For tenant developers

- **A pull in Git sync warns about an old `pipeline.yaml` or a `pages:` list, as `volvel deploy`
  does.** The warnings use the same words as the command line. While the branch has such a file,
  a notice on the Git sync screen lists the warnings, also after a reload. **History** keeps the
  warnings of each push and pull. To remove them, run `volvel upgrade` in the repository and
  commit the result.
