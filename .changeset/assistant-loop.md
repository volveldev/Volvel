---
"@volvel/sdk": minor
---

### For tenant developers

- **The assistant answers as a stream, and every change waits for you.** `POST /tenants/{t}/assistant/conversations/{id}/messages` with `{ text, context }` answers as server-sent events, each with JSON `data`:
  - `text` `{delta}` as the reply is written;
  - `tool` `{id, name, phase, summary}` while a tool runs (`running`, `done` or `failed`), in words and never with its input;
  - `action` `{id, tool, summary, diff?}` for a change the assistant proposes;
  - `usage` `{input, output}` after each call to the provider;
  - `saved` `{messageId}` once the reply is kept;
  - and last `stop` `{reason, message}`. `reason` is `end`, `waiting`, `length`, `refusal`, `error`, `rate_limited`, `cap_reached`, `limit` or `stopped`, and `message` says what happened and what to do.
- **Reads run at once; nothing is written until you press Do it.** A change waits as an action, and `POST /tenants/{t}/assistant/conversations/{id}/actions/{actionId}` with `{ decision: "do" }` or `{ decision: "decline" }` decides it, answering with the rest of the reply as a stream. Do it checks your permission again at that moment, makes the change as you, and the audit log records it as yours with `via: "assistant"`, the conversation and the action. Declining writes nothing. A change is decided once: a second press, from any tab, answers 409 `action_closed`, as does one that waited 30 minutes or was left when you sent a new message.
- **Refusals come before any stream opens,** as ordinary errors: `assistant_off`, `assistant_not_set_up`, `cap_reached`, `forbidden`, `conversation_busy` (one reply at a time per conversation) and `too_many_streams` (two replies at once per person).
- **Closing the connection stops the reply** and keeps what was written so far, with `stop: stopped`. A conversation read back has each message's `stopMessage` and the changes proposed in it, as `actions`.
- **The month's usage no longer drops when a conversation is deleted.** `GET /tenants/{t}/assistant/usage` and the monthly cap read a counter kept per person and month, for 13 months, which deleting a conversation does not lower. A person no longer on the instance is listed with a null name and email.

### For operators

- **Two settings bound one reply of the assistant:** `ASSISTANT_MAX_STEPS` (20 calls to the provider, from 1 to 200) and `ASSISTANT_TURN_SECONDS` (300 seconds, from 10 to 3600, not counting a confirmed change's own wait). Past either, the reply stops and says which setting decides it.
- **Proxies in front must not buffer** the assistant's replies, as for the run event stream.
