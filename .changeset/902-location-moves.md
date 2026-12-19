---
"@volvel/sdk": minor
---

### For operators

- **A database location moves to a new address of the same database at once.** Volvel compares the
  Postgres system identifier and the database name on the old and the new server. If they are the
  same, Volvel saves the new address.
- **A move to any other database needs a reason, and every tenant in the location is told.** Send
  the reason as `reason`. Each tenant that keeps its tables in the location gets an entry with that
  reason in its own audit log.
- **Only an operator who is signed in to the console can change the address of a location.** A new
  address sent with an API key is refused with 403. An API key can still register a location, change
  its description and remove it. If a script of yours changes the address of a location, change the
  address in the console instead.
- **The Edit dialog on Database locations says what a new address does.** If the move needs a
  reason, the dialog shows **Reason for the move**.
