---
"@volvel/sdk": patch
---

### For tenant developers

- **A connection accepts a path whose first part contains a colon.** Google's APIs use such paths, for example `/messages:send`. Before, `client.post("/messages:send")` failed with "A connection can only call its own base URL, not null." The connection now sends the request under its base URL. This applies to `http` and `oauth2` connections, to a connection's test path, and to a script that you run locally. A connection still refuses a full address of another site.
