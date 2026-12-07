---
"@volvel/sdk": minor
---

### For operators

- **A worker has its own image.** Each release publishes `volvel/worker` beside `volvel/volvel`, at
  the same version: the worker alone, running as `node`, with no control plane, console or
  documentation in it. `deploy/worker/compose.yaml` runs it, with your instance's address in
  `VOLVEL_URL` and the credential in a `worker-token` file readable by uid 1000; set
  `VOLVEL_VERSION` when your instance is at another version. `VOLVEL_IMAGE` is no longer read
  there: an `.env` that sets it can drop it. The command the Workers page shows when a credential
  is made now starts this image with `docker run`, so it runs on any machine with Docker. See
  "Run a standalone worker in another network".
