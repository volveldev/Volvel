---
"@volvel/sdk": patch
---

### For operators

- **Long chats cost less.** Once the tool results a chat sends back to the provider pass about
  40,000 tokens, the oldest are sent as a one-line note ("Left out to save room: what read_page
  answered at step 3 of this chat. Call read_page again to see it now."), all but those of the
  last few steps. The note moves in large steps, so the provider's prompt cache holds between
  them. The chat as it is kept and shown is not changed, and the assistant reads a page again
  when it needs it. `ASSISTANT_TRIM_AT` sets the threshold, from 1000 to 1000000 tokens.
