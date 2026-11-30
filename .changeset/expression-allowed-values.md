---
"@volvel/sdk": minor
---

### For tenant developers

- **The expression editor offers a field's allowed values.** When a field's schema lists the
  values it takes (an `enum` in a start's input, an event's payload or a script's output), typing
  `trigger.clinic == ` offers `'northside'`, `'riverside'` and `'hilltop'`, and so do `!=` and the
  items of `in [`. A text that is not one of them, such as `trigger.clinic == 'eastside'`, is
  underlined as a warning ("clinic is one of northside, riverside or hilltop, so it is never
  "eastside""). It is not an error: the flow still saves and deploys. Where several starts send a
  field, its values are offered only when every start lists them.
- **A start's tags are one expression to a row.** Each tag of a webhook, schedule or event start
  (and of the trigger and schedule kinds) has its own expression editor, with completion and its
  underline. **Add a tag** adds one, and each row has buttons to move it up or down and to remove
  it. A row left empty is not saved.
- Fernhill's `inventory/low` event now lists the three clinics for `clinic`.
