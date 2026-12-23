# Decision 0036: a file leaves the file storage through a written entry

Status: **accepted**, 2026-12-23.
Date: 2026-12-23.
Prompted by: #1324, part of 0.15.0.

## Context

The rows of Volvel are in Postgres, and its files are in an object store. The store takes no part in a transaction, it may not answer, and Volvel never lists it. A deletion used to commit its rows and then try once to remove each file. When that failed, no row named the file any more, so nothing could find it again. An upload stores its file before its row, and had the same end when the row never came.

## Decision

1. The table `object_removal` holds the keys of the files that have to go. An entry holds the key, when to try next, the number of tries, and since when. It holds no name of a person or a tenant.
2. The transaction that removes the last row that names a file writes the entry (`removeObjectsLater`). After the commit, `removeObjects` tries at once, as before.
3. A file that is stored before its row gets an entry first, for 24 hours (`expectObjects`). The transaction that adds the row takes the entry out (`keepObjects`). When there is no entry any more, that transaction must fail: the file may be gone.
4. The background step "files to remove" takes what is due. It holds the lock of an entry until the store has answered, so nobody can take back a file that is being removed. After a failure it waits 1 minute, then twice as long each time, up to 6 hours. After a day, the log says that the files are still there.
5. The table belongs to the instance. The export of a tenant leaves it out. An import can bring a tenant back under the keys it had, so it postpones their entries before it looks at the store, and takes them out when it commits.

## Consequences

- New code that removes a file, or stores one before its row, uses these functions and does not call `storage.remove` itself. The places that still do are changed after this one: uploads, the clean-up of history, and the sweep of app files.
- A removal can come twice. That is right: to remove a file that is not there is not an error.
- Files that were left in the store before this stay there, because Volvel does not list it.
