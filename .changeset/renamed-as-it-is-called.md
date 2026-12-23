---
"@volvel/sdk": patch
---

### For tenant developers

- **A webhook or a form that is called while a deploy renames its step starts the flow.** Before,
  the call was refused with "has no trigger" and the old name of the step. **Last fired** and
  refused requests are now kept under the new name.
- **A webhook answers 503 with the new code `webhook_changing` when deploys change it again and
  again at the moment it is called.** This is rare: Volvel first tries the call five times. The
  request started nothing. The sender must send it again after the time in `Retry-After`.
- **A form that a deploy changes at the moment it is sent asks the person to send it again.** This
  is when more than the name of its step changes, such as its fields. The form keeps the answers.
