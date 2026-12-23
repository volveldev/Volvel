---
title: Start a run from a webhook
description: Send a request to a webhook's address, sign it so that only the sender can start the run, and see what is refused.
subjects: [api, runs]
---

## Start a run from a webhook

By the end you will have started a script by sending a signed request to its webhook address, and seen the refusals of a wrong signature and a stale timestamp.

## Before you start

- A script and a webhook trigger that starts it, deployed in a workspace. The trigger's address is shown with the trigger to those who may manage it; through the API it is `url` in `GET /api/v1/tenants/<t>/workspaces/<w>/triggers`. It ends in a token that begins `vxh_`. See [the webhook address and its key](../../explanation/flows/webhook-address-and-key).
- The sender's shared secret, saved as a secret of the workspace, and its name in the trigger's `verify`. The example trigger is a file of the repository, `platform/hooks/orders.trigger.yaml`:

  ```yaml title=platform/hooks/orders.trigger.yaml
  schemaVersion: 1
  body:
    type: webhook
    script: hooks/echo
    verify:
      scheme: hmac-sha256
      header: X-Signature
      secret: HOOK_SECRET
      prefix: "sha256="
      timestampHeader: X-Timestamp
      signed: "{timestamp}.{body}"
      toleranceSeconds: 300
  ```

- The triggers of the workspace are not paused. A dev workspace starts with them paused.

## Send a signed request

:::steps
1. Read the address, and keep it as secret as a password: whoever holds the token can call it.

   ```bash
   curl -s -H "authorization: Bearer $VOLVEL_KEY" "$WS/triggers"
   ```

2. Sign the request the way the trigger's `verify` says. Here the signature is the HMAC-SHA256, in hex, of the timestamp, a dot and the exact body, with `sha256=` before it. Send the timestamp in seconds since 1970 in `X-Timestamp`.

   ```js title=sign.mjs
   import { createHmac } from "node:crypto";

   const [url, secret] = process.argv.slice(2);
   const body = JSON.stringify({ order: "A-1001", total: 42 });
   const timestamp = String(Math.floor(Date.now() / 1000));
   const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
   const response = await fetch(url, {
     method: "POST",
     headers: {
       "content-type": "application/json",
       "x-timestamp": timestamp,
       "x-signature": `sha256=${signature}`,
       "idempotency-key": "order-A-1001",
     },
     body,
   });
   console.log(response.status, await response.text());
   ```

3. Run it with the address and the secret.

   ```bash
   node sign.mjs "$HOOK_URL" "$HOOK_SECRET"
   ```

   ```text
   202 {"runId":"01a20a4b-cd30-72e8-9f55-fca0ba7687c6"}
   ```

4. Read the run. Its input is the body, and its trigger is the webhook.

   ```bash
   curl -s -H "authorization: Bearer $VOLVEL_KEY" "$WS/runs/<run id>"
   ```

   The run shows `"trigger": {"type": "webhook", "trigger": "hooks/orders"}` and `"input": {"order": "A-1001", "total": 42}`.
:::

## What the address takes

- The body is JSON, a form (`application/x-www-form-urlencoded`) or text. It becomes the script's input. A trigger set to hand over the whole request gives the script the method, the headers, the query and the raw body as well. `authorization`, `cookie` and `proxy-authorization` are not passed on.
- Volvel reads a number in the body with about 15 digits. A longer number, such as the ID `1234567890123456789`, becomes another number in the input. The run then says how many such numbers there were and where, above its input in the console and in `trigger.roundedNumbers`. Ask the sender to send such an ID as text. A trigger that hands over the whole request also gives the script `rawBody`, which has the body exactly as it was sent.
- The signature is checked on the raw bytes you sent, so sign the same string you send. `hmac-sha256` and `hmac-sha1` are supported, written in `hex` (the default) or `base64`. `prefix` is what comes before the signature in the header, and `signed` says what was signed: `{body}` and `{timestamp}` stand for the raw body and the timestamp header, and `{body}` is the default.
- With `timestampHeader` set, a request whose timestamp is further from now than `toleranceSeconds` (300 if left out, at most 86,400) is refused, so that a captured request cannot be sent again later.
- The `idempotency-key` header (1 to 200 characters) makes a repeated delivery harmless: it answers 202 with the same `runId`. See [Start a run safely twice](start-a-run-safely-twice).
- A flow whose trigger says `respond: flow` holds the request open for up to 25 seconds so that the flow can answer it, and answers 202 with the `runId` if the flow has said nothing by then. That includes a flow that failed before it answered: the 202 comes at once. A flow's answer carries the flow run's ID in `x-flow-run`; the 202 does not.
- The address is limited to 120 requests a minute for each caller address: see [how rate limits work](../../explanation/api/how-rate-limits-work).

## Answer from the flow

A flow can answer the request itself. The trigger says `respond: "flow"` and a respond step gives the `status`, `headers` and `body`, each an expression over `trigger`. The first respond step that runs is the answer, and the flow carries on after it.

```yaml title="platform/check/answer-now.flow.yaml"
schemaVersion: 1
body:
  nodes:
    hook:
      type: trigger
      trigger:
        type: webhook
        respond: flow
    answer:
      type: respond
      status: 201
      headers:
        x-check: "'yes'"
      body: "{'got': trigger.a}"
    after:
      type: set
      values:
        after: "'carried on'"
  edges:
    - from: hook
      to: answer
    - from: answer
      to: after
```

In TypeScript the same flow is `defineFlow` with `trigger.webhook({ respond: "flow" })`, `step.respond({ status, headers, body })` and `step.set(...)`, and `edges: [["hook", "answer"], ["answer", "after"]]`. The build writes the same flow from either.

A request of `{"a": 1}` answers `201` with the body `{"got":1}`, the header `x-check: yes` and `x-flow-run`. A form body `a=7` gives `{"got":"7"}`, because a form's fields are text. A flow that waits longer than 25 seconds before it answers gets the 202 at 25 seconds.

## The result

The webhook answers 202 and a `runId`. The run is queued and starts on a worker.

## If it does not work

- **401 `signature_invalid`, with a `detail` that says why.** "The X-Signature header is missing."; "The X-Timestamp header is missing or is not a time."; "The request's timestamp is too far from now."; or "The signature does not match." Check the secret, the prefix, the encoding, the signed text and that the clock of the sender is right.
- **404 "The webhook was not found."** The token is wrong, or the trigger was removed or renamed without a `key`. A renamed trigger takes a new address unless it has a `key`.
- **503 `trigger_paused`.** This webhook is paused, or every trigger in the instance is. Resume it. A sender that retries gets through then.
- **503 `webhook_changing`.** Deploys changed this webhook again and again at the moment it was called. The request started nothing. The sender must send it again after the time in `Retry-After`.
- **503 `workspace_paused`.** The workspace's triggers are paused. A dev workspace starts that way.
- **400.** The body could not be read, for example JSON that does not parse.
- **413 `payload_too_large`.** The body is more than 1 MiB (1,048,576 bytes).
- **429 `rate_limited`.** More than 120 requests a minute from one address. Wait for `retry-after`.
