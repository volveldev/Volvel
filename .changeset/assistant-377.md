---
"@volvel/sdk": patch
---

### For tenant developers

- **The assistant cancels runs, and pauses or resumes triggers.** Ask it to cancel a run or a flow run, or to pause or resume a schedule, webhook, event trigger or form, in the workspace you have open. Each waits on a card for **Do it**. A cancel's card says what the run has done so far, and that canceling cannot be undone; it waits for you in **Auto** too. Once done, the card links to the run or to the trigger. It needs the same permission as doing it yourself: `run:write`, `flow_run:write` or `trigger:write`, and the audit log says it was done via the AI assistant.
