---
"@volvel/sdk": minor
---

### For tenant developers

- **Using the assistant is a permission of its own, and nobody has it yet.** A new built-in role, `assistant_user`, gives `assistant:write` (chat with the assistant, which acts as you and asks before every change) and `assistant:read` (see your own past chats). No wildcard gives either: a tenant admin's `*:*` does not, and no existing role changed. A tenant admin hands it out by binding `assistant_user`, or a custom role that names `assistant:write`, at the tenant, to a member or a group. A tenant admin who wants the assistant gives it to themselves the same way.
- **The assistant's settings are their own permission too.** `assistant_settings:write` chooses the provider, the model and the key, turns the assistant on or off and sets a monthly cap of tokens; `assistant_settings:read` sees them, never the key. A tenant admin holds both, and `viewer` and `developer` read them. The API is `GET` and `PUT /tenants/{t}/assistant/settings`, `POST /tenants/{t}/assistant/settings/check` to check a key and list the models it can use, and `GET /tenants/{t}/assistant`, which tells anyone in the tenant whether they may use the assistant now. A key is checked with the provider before it is saved and is never shown again; changing the provider asks for a new key. Every change and every check is in the audit log under **Assistant**, without the key. The settings screen follows.
- **A tenant export carries the assistant's settings,** with the key sealed under the tenant's key as the repository's token is. An imported tenant arrives with the assistant turned off.

### For operators

- **`ASSISTANT_OFF=true` turns the assistant off for every tenant,** whatever their settings say: nothing is sent to a provider.
- **Tenant powers has a section "The assistant",** to turn it off for one tenant. A tenant admin cannot turn it on again; only an operator can. With `ASSISTANT_OFF` set, the section says so and its button is disabled. `PATCH /tenants/{t}` takes `assistantBlocked`, from an operator only.
