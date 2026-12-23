---
"@volvel/sdk": patch
---

### For operators

- **The assistant says when Stop did not work.** Before, a **Stop** that did not reach the instance was lost without a word, and the reply went on. Now a line says that the reply goes on, and you can press **Stop** again. Another line shows while the instance ends the reply.
- **A double-click on Stop or Send does one thing.** Before, a double-click on **Stop** also sent what was in the message box. A double-click on **Send** also stopped the reply. Now the second click does nothing.
- **Past the monthly cap, the assistant says so when it opens.** Before, the message box was there after a reload, and only a sent message was refused. Now the line about the cap takes the place of the box. You can still decide a change that waits.
- **A Stop that comes late does not end the next reply.** Before, a slow or repeated **Stop** ended the reply that was being written when it came. Now the console says which reply it stops. In the API, `reply` in the body of `POST …/stop` does this, with the ID from the `reply` event that begins the stream.
