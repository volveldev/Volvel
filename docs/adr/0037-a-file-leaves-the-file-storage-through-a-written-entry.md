# Decision 0037: a file leaves the file storage through a written entry

Status: **accepted**, 2026-12-23.
Date: 2026-12-23.
Prompted by: #1324, part of 0.15.0.

## Context

The rows of Volvel are in Postgres, and its files are in an object store. The store takes no part in a transaction, it may not answer, and Volvel never lists it. A deletion used to commit its rows and then try once to remove each file. When that failed, no row named the file any more, so nothing could find it again. An upload stores its file before its row, and had the same end when the row never came.

## Decision

1. The table `object_removal` holds the keys of the files that have to go. An entry holds the key, when to try next, the number of tries, since when, and whether it is being removed now. It holds no name of a person or a tenant.
2. The transaction that removes the last row that names a file writes the entry (`removeObjectsLater`). After the commit, `removeObjects` tries at once, as before.
3. A file that is stored before its row gets an entry first, for 24 hours (`expectObjects`). The transaction that adds the row takes the entry out (`keepObjects`). When there is no entry any more, that transaction must fail: the file may be gone. **After a failure, a file is removed only while its entry is still there** (`removeUnkept`). A change can fail after its commit, or its answer can be lost. Then the row is there and the entry is gone. So nothing writes a new entry after a failure. This holds for an upload and for an import.
4. The background step "files to remove" takes what is due. It marks an entry as held until the store has answered, for at most 10 minutes, and changes or removes only an entry that it still holds. So nobody can take back a file that is being removed. No connection to the database is open meanwhile. After a failure it waits 1 minute, then twice as long each time, up to 6 hours. After a day, the log says that the files are still there.
5. The table belongs to the instance. The export of a tenant leaves it out. An import can bring a tenant back under the keys it had. Entries are touched only once the import's files are checked: the import takes the entries of its own files back in its transaction (`takeBackObjects`), and only then asks the store what is there. So nobody else can remove these files until the import ends, and a rollback brings the entries back. An import can lose its connection and still be writing entries down: a short lock for each tenant makes the next import of that tenant wait for them.
6. **A key is used once.** An entry can wait for hours, and a file that is stored again under the same key would then be removed while it is in use. Keys hold an ID that is made for one row, or for one upload. Only an import uses a key again.

## Consequences

- New code that removes a file, or stores one before its row, uses these functions and does not call `storage.remove` itself. The places that do not yet are changed after this one: uploaded files, the files of apps (their upload and their sweep), the copies that a clone makes, and the clean-up of history.
- A removal can come twice. That is right: to remove a file that is not there is not an error.
- One case is accepted: the store carries out a removal long after Volvel gave it up. A file that was stored again under the same key would then go. Only an import uses a key twice, and only for a tenant that was deleted on this instance shortly before.
- Files that were left in the store before this stay there, because Volvel does not list it.
