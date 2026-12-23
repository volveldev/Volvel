---
"@volvel/sdk": patch
---

### For operators

- **Live updates start again after a first try that failed.** Volvel opens one database connection to hear about changes. Before, if the first try failed, live updates stayed off until you restarted Volvel. For example, the database had no free connection at that moment. Workers also took new work later than they do with live updates. Now Volvel tries again.
- **Apps open again after their files were not read once.** Volvel reads the files that draw an app one time and keeps them. Before, if that read failed, these apps did not open until you restarted Volvel. Now the next visit reads the files again.
- **A connection test ends after one failed request.** Before, if the console did not get the result at the first try, the test did not end on the screen. The same was true for a test alert, and for a schema that a worker reads from code. Now the console asks again, and it shows each result once.
- **A retry that fails says why.** When a list shows what was not done, such as runs that were not canceled, you can retry those. Before, if that request failed, the console said nothing. Now it shows the error, and the list stays open.
