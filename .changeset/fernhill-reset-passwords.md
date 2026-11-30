---
"@volvel/sdk": patch
---

### For operators

- Setting the Fernhill example up again with `--reset` works. When the old tenant was deleted, its people's accounts lost their passwords, and the seed stopped when it tried to sign in as them. Now each person gets the demo password back through a one-time link. This works on an instance that doesn't send mail; where mail is set up, the seed says to start from a fresh instance.
