---
"@volvel/sdk": patch
---

### For operators

- **A secret of several lines keeps its line breaks when you paste it.** The console put a pasted
  private key on one line and did not say so. Scripts that read the key then failed. Now the field
  keeps the lines and shows how many it holds, and it does not show the value. This is also true
  for a replaced value and for a connection's token or key. If you pasted a key of several lines
  into the console before this release, replace it.
