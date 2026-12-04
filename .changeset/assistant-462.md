---
"@volvel/sdk": patch
---

### For tenant developers

- **The assistant knows up front that a resource defined in your repository is changed there.**
  Asked to change a script, flow or other resource your repository's code defines, it no longer
  tries a draft and fails with "The manifest is not valid: /body/source is required". `describe`
  and `can_i` say that it is kept in the repository and changed there, naming the file that
  defines it when the bundle carries it, and the assistant tells you to make the change there and
  deploy. It does not draft or delete such a resource. Once a person takes one over in its
  editor, the assistant drafts it like anything else.
