---
"@volvel/sdk": minor
---

### For tenant developers

- **A pull in Git sync does not move a folder back after the console moved it.** A resource that
  your TypeScript defines stays at its new path, because Git sync does not build code. A branch
  that still has the old paths gives nothing to a pull. The next push writes the files at the new
  paths. If a file at an old path also changed on the branch, the pull asks you to select a side.
  **Take branch** puts that one resource back at its old path.
