---
title: Service accounts of the instance
topic: volvel-instance-service-accounts
description: "A key that is not a person and belongs to no tenant: its two roles, what it can never do, its keys, how it gets into a tenant, and the instance's MCP endpoint."
subjects: [access, operators, agents]
---

A **service account of the instance** is an identity for a program, not a person, that belongs to the instance and to no tenant. Use one when something must watch or run routine work across the instance without an operator's own API key: a monitor that reads every tenant's health, or an agent that answers "why are runs waiting?".

Only operators make them, in **Instance** under **Service accounts**. An instance account never signs in to the console. It acts through API keys, and everything it does is audited under its own name.

## Two roles at the instance

An instance account holds a role bound at the instance, as an operator does. Two built-in roles are for it:

| Role | What it holds |
| --- | --- |
| `instance_reader` | Reads the instance's settings and health, and every tenant's figures. Changes nothing. |
| `instance_operator` | The routine work of an operator, such as pausing triggers. |

An operator gives an instance account only roles the operator holds.

## What it can never do

Whatever role it holds, an instance account is refused at the instance anything that would let a key make keys or power: writing bindings, access grants, members, roles or service accounts. A leaked key therefore cannot make more keys or widen itself. Reading these is allowed where the role reads them.

Its instance roles also never reach inside a tenant. To a tenant it has no standing: the tenant is not there to it, and the answer is 404.

## Keys

An account has API keys, each shown once when made. An instance key always ends: when no date is given it ends 90 days from now, and it may end at most 365 days from now. The list shows each key's expiry and last use, and a key can be revoked. Turning the account off stops it and every key it has at once. Deleting the account removes it.

The routes are `GET` and `POST /instance/service-accounts`, `GET`, `PATCH` and `DELETE /instance/service-accounts/{id}`, `GET` and `POST /instance/service-accounts/{id}/api-keys`, and `DELETE /instance/service-accounts/{id}/api-keys/{keyId}`. Reading needs `instance:read`; changing needs `binding:write`, which operators hold.

## How it gets into a tenant

There are two ways, and neither uses its instance roles.

- **An operator's access grant.** The operator opens a grant for the account: `POST /tenants/{t}/access-grants` with `serviceAccountId`, a reason and a duration, as for the operator's own grant. It is time-limited, the tenant's admins see it and every request made under it, and each request is audited as operator access, under the account's name. It ends when it expires, when it is deleted, or when the account is turned off. A grant cannot be opened for an account that is turned off.
- **The tenant's own binding.** A tenant admin binds the instance account to a role in the tenant, as for a member. It is standing, it shows on the tenant's access screen, and the tenant can revoke it. The tenant's pickers offer instance accounts marked as belonging to the instance.

Where it holds a role in a tenant, the [workspace's MCP endpoint](../../../develop/reference/access/mcp) works for it there, with the tools that role allows.

## The instance's MCP endpoint

```text
POST /api/v1/mcp
```

An MCP server named `volvel:instance`, for a key holding `instance:read`: an instance account's, or an operator's own. With no key the answer is 401; a key without `instance:read`, such as a tenant's own service account, gets 403. Streamable HTTP, with no session.

| Tool | What it does |
| --- | --- |
| `get_instance_health` | The instance's health: database, object store, migrations, workers, waiting runs, late background steps and the tenants that are not well, with what to do. |
| `list_tenants` | Tenants by slug with each one's status (`ok`, `waiting`, `failing`). Takes `search` and `limit` (up to 200). |
| `get_tenant_health` | One tenant's health now. Takes `tenant`, a slug or an ID. |
| `get_tenant_figures` | One tenant's figures. Takes `tenant`, `names`, `every`, `hours` (1 to 720) and `by` (`workspace`). |
| `get_instance_figures` | Every tenant's figures together. Takes `names`, `every`, `hours` and `by` (`tenant`). |
| `why_runs_wait` | One tenant's waiting runs: what its health says to do, how many are due and for how long, and the last hour's waits for no slot, fair share, memory and the workspace limit. Takes `tenant`. |

Figures and health are the instance's data: counts and times, never a row, an input or an output. `instance:read` is enough to read them in every tenant, with no access grant. The tools offer nothing inside a tenant.

## Related

- [Who runs what](who-runs-what).
- [The MCP endpoint](../../../develop/reference/access/mcp).
