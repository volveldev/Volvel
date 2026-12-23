---
"@volvel/sdk": patch
---

### For tenant developers

- **You get your rows when another person who opened the same rows closes the page.** This is about
  a data source that only workers reach. When several people open the same rows at the same time,
  Volvel asks a worker once for all of them. Before, the others got an error if the first person
  closed the page before a worker started the read. Now Volvel asks a worker again.
