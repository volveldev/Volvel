---
"@volvel/sdk": patch
---

### For tenant developers

- **Setting a draft aside from the assistant no longer fails while a deploy runs.** When a
  deploy of the same workspace was settling its drafts, pressing **Do it** on the assistant's
  card to set a draft aside could fail with a database error. It now waits for the deploy and
  then sets the draft aside.
