---
"@volvel/sdk": patch
---

### For operators

- **`volvel tenant import` sends a file of any size.** It held the whole export file in memory as
  it sent it, so an import larger than the memory of the machine sending it was stopped. It now
  reads the file only as fast as the instance takes it: a 3.85 GB export was imported holding
  about 220 MB.
- **What more hardware buys is measured.** The sizing page has the same load on control planes
  and databases of 1, 2 and 4 CPUs: each doubling a little more than doubled reads and scripts.
  Moving a tenant gives the time for one of 3.7 GB of files.
