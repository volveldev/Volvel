---
"@volvel/sdk": minor
---

### For tenant developers

- **An idempotency key now belongs to the caller that sent it.** The same key from another person or
  API key starts its own run. The same key from the same caller still returns the first run. A
  webhook keeps the keys of its senders apart from the keys of other webhooks.
- **A run shows its idempotency key as the caller sent it.** The run API and
  `ctx.run.idempotencyKey` show it. A run that Volvel started, such as a flow step or a schedule,
  shows Volvel's own key, such as `flow:…` or `schedule:…`.
- **A key that starts with one of Volvel's own prefixes gets a 400 answer.** Volvel uses these
  prefixes, such as `flow:` and `schedule:`, for the runs that it starts. Any key without one of
  these prefixes is from a caller.
- **Two runs can now have the same `ctx.run.idempotencyKey`.** Two callers can send the same key. If
  a script gives the key to another system, and two callers can start the script, give that system
  `ctx.run.id`.
- **After the upgrade, a key that you sent before the upgrade starts a new run.** Runs from before
  this release keep their keys in the old form, without the caller. So Volvel does not find the
  earlier run.
- **Only a test run in a dev workspace lets you decide its approvals yourself.** A test run of a
  draft or of a local build in a dev workspace is a test run. A run of what is deployed is an
  ordinary run, also from `test-runs`, and its approvers decide its approvals. In a dev workspace, a
  person with `resource:write` can still test a deployed flow as a test run.
- **Outside a dev workspace, a test run of a flow starts only at its manual trigger.**
- **An Answer step can set fewer headers.** It can set `content-type`, `content-language`,
  `content-disposition`, `cache-control`, `etag`, `last-modified`, `expires`, `vary` and
  `retry-after`. It can set `location` only with a status from 300 to 399. It can also set headers
  whose names start with `x-`, except the headers of the server, such as `x-forwarded-for` and
  `x-flow-run`.
- **A flow does not set the headers that a proxy in front of Volvel acts on.** These are the names
  that start with `x-accel-`, `x-sendfile`, `x-lighttpd-`, `x-envoy-` or `x-litespeed-`.
- **A deploy refuses any other header, such as `link` and `set-cookie`.** In a flow deployed before
  this release, the Answer step fails on such a header. Remove the header from the step.
- **A rerun starts the script that ran.** If the script was renamed, a rerun on the active version
  starts it at its new path. It does not start another script that now has the old path.
- **A retry starts the flow that ran.** If the flow was renamed, a retry on the active version or on
  another version starts it at its new path. If that version has no such flow and another flow has
  the old path, the retry gets a 409 answer.
- **An approval link shows nothing to a person who can no longer decide.** The link page answers 403
  for a member who was suspended, who lost `approval:write`, or who is no longer an approver.
- **You can now type a header name or a status in an Answer step.** Before, the box put the chosen
  name back after the first letter. The other lists that search as you type, such as **Who** in
  **Give access**, are fixed too.
- **The status list of an Answer step now has the redirect statuses.** These are 301, 302, 303, 307
  and 308. When the status is not a redirect, the list of header names marks `location` "on a
  redirect only".
