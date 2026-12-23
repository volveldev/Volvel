---
"@volvel/sdk": patch
---

### For operators

- **The archive of an audit month keeps its entries when the month comes back.** An import can
  bring entries of a month that the instance archived before. When the instance archived that month
  again, it wrote over the files of the first archive. The entries of all other tenants in that
  month were then lost. Now it adds the new entries in files of their own. If this happened to an
  archive before, only a backup of the object store has the lost entries.
- **The files of an audit archive have longer names.** An example is
  `part-0001-1f2e3d4c5b6a.jsonl.gz`. The manifest lists each file of the archive. A file that the
  manifest does not list is left from a pass that failed, and the archive does not need it.
