---
"@volvel/sdk": minor
---

### For tenant developers

- **A start is chosen from five cards.** **By hand**, **Event**, **Schedule**, **Webhook** and
  **Form** sit side by side under **How it starts**, and the arrow keys move between them.
  Changing the kind and changing it back brings back what the start held, and its connections
  stay.
- **What a start takes is built field by field, beside the form people will get.** A manual start
  and a form start now share one builder: label, name (shown as `trigger.name`), type (text,
  number, whole number, yes or no, date, email, pick from a list), required, a word of help, and
  limits. A pick takes its values as a list. Under it, **Preview** draws the form that **Start**
  and **Test** will show, from the same schema. **Edit as JSON Schema** stays, and the two stay in
  step. A schema from your repository that uses `enum`, `format`, `pattern` or `$schema` now shows
  as fields, and a change in the builder keeps everything it does not edit.
- **An event start shows what the event carries.** Choosing an event lists the fields of its
  payload with their types, and the filter is checked against them: `event.payload.` completes
  them. An event that declares no fields says so.
- **A webhook can declare what its body holds**, with the same builder, or say that you do not
  know the shape, which leaves it untyped.
- **A flow with more than one start says what each sends.** **What each start sends** marks a
  field that one start does not send, names that start and the steps that read the field, and
  explains that later steps can rely on a field only if every start sends it. It offers no fix:
  you add the field to the start.
- A required field that is one of a few choices now shows its asterisk like any other field, in
  every form drawn from a schema.
