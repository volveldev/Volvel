---
"@volvel/sdk": minor
---

### For tenant developers

- **The assistant runs scripts, starts flows and decides approvals, each confirmed in the chat.** It is offered the same tools as an agent over MCP, worked out from one list with the same checks: a script you may run, a flow you may start, and approvals you may decide. Each waits on a card that says what will happen ("Start `inventory/reorder` with sku SKU-118, quantity 40.", "Reject "Order 40 × SKU-118" in `inventory/reorder`, step `approve` with the comment "Price too high"."), and nothing starts or is decided until you press **Do it**. A value under a secret-named key shows as `[redacted]` on the card, and a long one is shortened.
- **Runs and approvals say they came from the assistant.** A run or flow run it started has `via: "assistant"`, the conversation's id and the action's id in its `trigger`. An approval it decided has `via: "assistant"` in `GET …/approvals/decided`, and the console's approvals history says "decided in the assistant". The audit entry names you, as for anything else you do.
- **The assistant never reads a secret, your own runs included.** A run's output and error are masked before they reach the provider, whoever started the run. Over MCP, an agent is still shown its own runs as they are.
