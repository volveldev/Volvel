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
- **A form that a deploy changes before it is sent loses no answer without a word.** Before, an
  answer whose field was gone was left out, and the person read "Thank you". Now the page shows the
  form as it is, keeps the answers that still have a field, and lists the others above the form. The
  person checks the answers and sends the form again. If your own program sends to a form, send only
  fields that the form has: an answer for another field is refused with 409.
- **A form that needs a sign-in shows the answers before the person signs in.** The answers are not
  kept at the sign-in, so the person can copy them first.
