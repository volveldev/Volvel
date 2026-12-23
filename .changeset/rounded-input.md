---
"@volvel/sdk": minor
---

### For tenant developers

- **A run says when a number in its input was rounded.** Volvel reads a number with about 15 digits. A longer one, such as an ID of 19 digits, becomes another number in the input. Before, nothing said so. The run now says how many such numbers there were and where, above its input in the console. A script finds the same in `ctx.run.trigger.roundedNumbers`. This applies to a webhook, to a run or a flow that the API starts, and to `volvel run --remote`. Ask the sender to send such an ID as text.
