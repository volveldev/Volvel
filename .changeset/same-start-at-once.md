---
"@volvel/sdk": patch
---

### For tenant developers

- **Two starts sent at the same moment with the same idempotency key both get the first run.**
  Before, the second one got the error 409. This change is for scripts, flows, models, webhooks,
  forms and the tools of an agent (MCP).
- **An agent (MCP) gets an error in plain words when the database fails.** The details are in the
  instance's log.
