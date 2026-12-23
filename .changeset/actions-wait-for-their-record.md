---
"@volvel/sdk": patch
---

### For tenant developers

- **An action waits for its record.** Its button is gray until the record is loaded, and says why.
  Before, a person who pressed it early was asked "Mark this record as paid?", with no name. The same
  is true after a move to the next record, after a reload, and when the record could not be loaded.
  An action that only opens or closes something does not wait.
