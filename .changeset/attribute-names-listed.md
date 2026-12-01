---
"@volvel/sdk": patch
---

### For tenant developers

- **A row rule's Attribute lists the attribute names your people have.** Pressing **Attribute** under **People with a matching attribute** lists every name your end users carry, the most carried first, with how many people carry each, and the built-in `email`. Typing narrows the list. A name no one carries yet is still taken, and the rule says "No one has the attribute clientid yet. The rule lets no one in by it until someone does.", so a misspelt name is seen before it is saved. A known name says how many people have it. Reading the names needs what changing the rules needs (`resource:write` in the workspace): `GET /tenants/{t}/workspaces/{w}/attribute-names` answers names and counts, never a value.

### For operators

- **A person's Attributes offer the names other people carry.** The **Name** field of an end user's **Attributes** lists the attribute names already in use, with how many people carry each, so `client_id` is not given as `clientid` to one person. A new name is kept as typed. `GET /tenants/{t}/end-users/attribute-names` (`end_user:read`) gives the same list.
