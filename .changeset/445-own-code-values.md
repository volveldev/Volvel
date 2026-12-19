---
"@volvel/sdk": patch
---

### For tenant developers

- **The documentation now says how Volvel keeps the values that your own code gives back.** Volvel
  keeps them as they were given. These values are what a script returns and a file that a script
  writes. They are also what a flow passes between steps or puts in an approval's detail.
- **Do not return a secret from a script, and do not pass one between steps.** If you do, the secret
  is in plain text in the run, the flow's steps, the file and the tenant's export. The console masks
  it on its screens, but it stays in plain text where it is kept.
