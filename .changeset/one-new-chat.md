---
"@volvel/sdk": patch
---

### For operators

- **Two messages sent quickly in a new chat of the assistant stay in one chat.** Before, each of them
  started a chat of its own. The second message now waits in the box until the first one has started
  the chat, and the panel says why.
- **A message that the assistant did not take is always back in the box.** If you had typed another
  one since, the first one was lost. Now both are there.
- **A chat that you open stays open.** If you opened another chat while a new one started, the panel
  changed to the new one by itself.
