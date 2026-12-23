---
"@volvel/sdk": patch
---

### For operators

- **A database location keeps its connections when a commit fails there.** This is about tenants that
  keep their tables in a database of their own. Before, each failed commit cost one of the instance's
  five connections to that database. After five, every request for the tables there got the answer
  "The database is busy" until you started the instance again.
- **A connection with an open transaction is closed and not used again.** The log then says "A
  connection was given back with a transaction still open."
