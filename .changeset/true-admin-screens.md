---
"@volvel/sdk": patch
---

### For operators

- **Access changes shows every change, not only the newest 200.** Select **Load more** to go back to
  the first change of the tenant. The changes that wait for approval come first. A link to an old
  change opens it, and says if the change was applied.
- **A member's panel no longer says "Nothing" when the read of the roles failed.** It now says that
  the read failed, and you can try again. This is also true for the people in a group, the people
  who hold a role, and the people an app is shared with.
- **The audit log keeps showing what you filter by.** When the other filters left no entry of the
  person you chose, **Who** said "Anyone" but the list was still filtered. The same was true for
  **Action** and **Done to**.
- **A wrong year in a date of the audit log no longer closes the page.** The screen says which date
  it does not use.
- **Alerts says when a workspace sends no alert.** If you saved **None** for both choices, it said
  that alerts would go there.
- **A new password that is too long is refused at its field.** Before, the screen said that your
  current password was wrong. A member's password has 12 to 128 characters.

### For tenant developers

- **`GET /access/releases` gives all access changes, a page at a time.** Without `limit`, a page
  still has 200 changes. Send `nextCursor` as `cursor` to get the next page. `status` gives only the
  changes with that status. `GET /access/releases/<id>` reads one change.
