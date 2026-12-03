---
"@volvel/sdk": patch
---

### For operators

- **Moving to another page no longer makes the assistant send the whole chat again at full price.**
  The assistant's instructions stay the same for the whole conversation. The day, the screen and
  whether the chat is in Auto now go with each message. So a message sent from another page, on
  another day or after turning Auto on still reads the conversation so far from the provider's
  prompt cache.
