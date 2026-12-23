---
"@volvel/sdk": patch
---

### For operators

- **A slow object store does not use up the database connections while files of an app are uploaded.**
  Before, each upload kept a database connection until the store had the file. With many uploads at
  the same time, other requests waited for a connection.
- **A file of an app that is uploaded again while Volvel removes the old one is kept.** Volvel removes
  files that no app used for a week. If a build uploaded the same file at that moment, the file
  was sometimes lost, and the app answered with an error for it.
