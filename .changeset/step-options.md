---
"@volvel/sdk": patch
---

### For tenant developers

- **A step says how hard it tries.** A script step, and a For each that runs a script, can set its
  own retries and time limit, in place of the script's: up to 10 retries and 3600 seconds. This is
  how a built-in step such as **HTTP request**, which never retries and cannot be edited, is given
  retries or more time. In a flow file, `retries: { limit: 3 }` and `timeoutSeconds: 120` on the
  step (`delaySeconds` and `backoff` too, where the script's will not do); in code,
  `step.script(path, { retries: { limit: 3 }, timeoutSeconds: 120 })`. For a For each they hold for
  each item's run. Left out, the script's own hold, as before.
- **A step's Options row.** A script or For each step's panel ends with one quiet **Options** row
  that names only what differs from the defaults ("Defaults · no retries, 5 min limit", or
  "4 at once · keeps going past a failed item"). It opens one editor for retries, the time limit
  and, for a For each, how many items run at once and what a failed item does, which moved there
  from the panel. On a phone it is a sheet from the bottom.
- **A step's run says what it was held to.** The run page shows "3 retries, 120 s (set on the
  step)", or that the limits are the script's own.

### For operators

- **Bundle format 6.** A flow whose step sets its own retries or time limit is built as bundle
  format 6. An instance before 0.8.1 refuses it, and the CLI says the instance does not read bundle
  format 6: upgrade the instance first. A bundle that sets none is built as before.
