---
"@volvel/sdk": minor
---

### For operators

- **Long text no longer slows the control plane more than its length.** The control plane reads long
  addresses, form answers, request bodies and messages in one pass.
- **A secret value longer than 16 KB is masked only in the form that it was given.** Volvel masks a
  shorter secret in more forms: in a URL, in JSON, in base64, and without its `Bearer`, `Basic` or
  `Token` word.
- **Two secret values that overlap in a text now become one `[redacted]`.** Volvel finds all the
  secret values in one pass over the text.
- **If the secret values of a run hold more than 2 MB of text together, Volvel masks the whole
  text.**

### For tenant developers

- **An email field accepts the same addresses as before.** A form now checks the length of an answer
  first. Then it checks the shape: no spaces, one `@`, and a `.` after it with text on both sides.
