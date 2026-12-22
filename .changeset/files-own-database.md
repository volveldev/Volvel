---
"@volvel/sdk": patch
---

### For operators

- **Volvel keeps each file that a row names, also when the tenant has a database of its own.**
  This fault was only in tenants whose tables are in a database location. **Files** showed no
  table for their files, so a person was able to delete a file that a row used. The regular
  clean-up of old history was also able to delete one. This occurred when two rows used the same file, and one of
  the rows stopped using it. After the retention time of the audit log, the clean-up deleted the
  file that the other row still used. The row still has the ID of the file, but the file does not
  open. A deleted file comes back only from a backup of your database and your object store.
- **The files of a deleted row go when their time ends, also when the tenant has a database of its
  own.** One deleted row can take the rows that refer to it with it. Volvel did not record the
  files of those rows, so the files stayed. The files of a table that you deleted permanently
  stayed too. This version does not delete those old files. You can delete them in **Files**.

### For tenant developers

- **A person who can read a row can open its file, also when the tenant has a database of its
  own.** Before, the answer was "The file was not found."
- **The buttons of an app can change rows, also when the tenant has a database of its own.**
  Before, a button that creates, changes or deletes a row answered that the table was not found.
