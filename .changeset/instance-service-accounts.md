---
"@volvel/sdk": minor
---

### For operators

- **Service accounts of the instance.** Under Instance → Service accounts, an operator makes a key
  that is not a person, for a monitor, a deploy pipeline or an agent. It can do an operator's
  routine work without an operator's own key, and everything it does is audited under its own
  name. It has one of two roles:
  - **Reads the instance**: its settings, health, and every tenant's figures.
  - **Operator's routine work**: the same, and pausing triggers and reading the instance's audit
    log.

  Its keys expire, after 365 days at most. Turning the account off stops every key at once. An
  account can never make keys, roles, bindings, members or access grants, whatever role it holds,
  so a key that leaks makes no more keys or power.
- **An instance account gets into a tenant two ways, never by its instance role.** An operator can
  open a time-limited access grant for it, recorded as operator access under the account's name.
  Or a tenant's admin can give it a role in the tenant, as for a member; it stays until the tenant
  removes it.
- **An MCP server for the instance**, at `/api/v1/mcp`, takes these keys (or an operator's). Its
  tools give the instance's health, the tenants, a tenant's health and figures, and why a
  tenant's runs wait.
