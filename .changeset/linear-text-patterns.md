---
"@volvel/sdk": minor
---

### For operators

- **Long text takes time in proportion to its length.** The control plane reads long addresses, form answers, request bodies and messages in one pass.
- **A secret value longer than 16 KB is masked as it is written.** Volvel masks a shorter secret in more forms: in a URL, in JSON, in base64, and without its `Bearer`, `Basic` or `Token` word. A longer value is masked only in the form it was given.
- **Secret values are found in one pass over a text.** Two secret values that overlap in a text become one `[redacted]`. If the secret values of a run hold more than 2 MB of text together, Volvel masks the whole text.

### For tenant developers

- **An email field takes the same addresses as before.** A form checks the length of an answer first. Then it checks the shape: no spaces, one `@`, and a `.` after it with text on both sides.
