---
"@volvel/sdk": patch
---

### For operators

- **Install on Fly with a Fly Postgres app, not Fly Managed Postgres.** The install page said to
  use Managed Postgres, and the instance cannot run on it: its users cannot create roles, and its
  address goes through a transaction pooler. The page now makes a Fly Postgres app with a database
  and a user that may create roles, and says that `fly storage create` sets names the instance
  does not read.
- **Restoring on Fly, files included, is written from a run.** A restore of the database and the
  files into a clean bucket was timed: 14 seconds to back up an instance of 216 MB of files, under
  two minutes to bring it back. The page now copies the bucket too, and makes the data role as the
  instance's own user: made by `postgres`, it stops the instance with "permission denied to alter
  role".
