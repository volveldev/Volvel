---
"@volvel/sdk": patch
---

### For operators

- **A tenant with a long history of pipeline runs can always be imported.** Before, Volvel could
  refuse the import with "It refers to something that does not exist, or is still referred to."
  This happened in some exports that had a model waiting for a later run of the same model. Export
  files that you already have work too.
