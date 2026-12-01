---
"@volvel/sdk": minor
---

### For tenant developers

- **Conversations with the assistant are kept for each person, and only they read them.** `GET /tenants/{t}/assistant/conversations` lists the caller's own, the latest first, a page at a time, each with its title, the workspace it was started in, when its last message was and the tokens it used. `POST` starts one, `GET …/{id}` reads it as a person does (its text, the tools the assistant used and what they answered, and why each reply ended, never a provider's own reasoning or signatures), `PATCH …/{id}` renames it, `DELETE …/{id}` deletes it, and `DELETE` on the list deletes all of the caller's in the tenant. Another person's conversation answers 404, a tenant admin's request included. Starting one needs `assistant:write`; reading, renaming and deleting your own need `assistant:read`. Both come with `assistant_user`. A service account's key is refused. A conversation with no title takes the first line of its first message. Keeping, renaming and deleting them is not in the audit log, as saved views are not.
- **A person's conversations go when they leave the tenant.**
- **`GET /tenants/{t}/assistant/usage?month=YYYY-MM`** gives the tokens the assistant used in a month, in total and per person, to whoever may read the assistant's settings. Never what anyone said.
- **Retention has a new period, Assistant conversations,** 90 days after a conversation's last message unless the tenant sets its own (`assistantDays` in `/tenants/{t}/retention`). A conversation goes whole, with all its messages.
- **A tenant export with history carries people's conversations;** one without history does not.

### For operators

- **`RETENTION_ASSISTANT_DAYS` sets how long conversations with the assistant are kept** after their last message, unless a tenant says otherwise: 90 days by default, from 1 to 3650. Instance health and Tenant powers show it with the other periods.
