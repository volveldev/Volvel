---
"@volvel/sdk": patch
---

### For operators

- **A console page now shows the changes that it missed while its live connection was closed.** The
  console keeps a connection open to hear about changes. The server can refuse that connection, for
  example when one person has more than five tabs open. The page connected again after a few seconds,
  but it did not read the changes made before that. For example, a model stayed **Queued** on the
  screen after its run finished. Now the page reads its data again when it connects.
