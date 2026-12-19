---
"@volvel/sdk": patch
---

### For tenant developers

- **The documentation now says what happens to a secret value that your own code gives back.** Volvel stores these values as they were given: what a script returns, what a flow passes between steps or puts in an approval's detail, and a file that a script writes. If one of them is a secret value, it is in plain text in the run, the flow's steps, the file and the tenant's export. The console masks it on its screens. Do not return a secret from a script, and do not pass one between steps.
