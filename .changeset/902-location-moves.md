---
"@volvel/sdk": minor
---

### For operators

- **A database location moves only to the same database, or tells every tenant on it.** When tenants keep their tables in a location, a new address that reaches the same database is saved at once. Volvel compares the Postgres system identifier and the database name on the old and the new server. Any other address needs a reason, sent as `reason`, and each tenant there gets an entry with that reason in its own audit log.
- **Only an operator signed in to the console changes the address of a location.** An API key can still register a location, change its description and remove it. A new address sent with an API key is refused with 403. If a script changes the address of a location, change it in the console instead. The **Edit** dialog on **Database locations** says what a new address does, and shows **Reason for the move** when a reason is needed.
