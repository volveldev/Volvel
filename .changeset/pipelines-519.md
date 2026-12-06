---
"@volvel/sdk": minor
---

### For operators

- A worker can now read a data source itself, for the extract models that come next in this release. On the worker host, a source on a private address is reached only when it is inside the new setting `WORKER_SOURCE_ALLOW` (networks and host names, comma separated, empty unless you set it). The host opens such a source to the worker of the tenant that bound it alone, on the source's port, and closes it before that worker's user is given to another tenant. Loopback and the host's own addresses are never opened. It is not `WORKER_EGRESS_ALLOW`, which opens what it lists to every tenant's scripts. The Compose file passes it to the worker host.
- A worker started beside the control plane (`MANAGED_WORKERS=process`) reads a source through the instance's own `EGRESS_ALLOW`, as the control plane does.
- Each time a worker is given a source's password for a read, the audit log says `data_source.served`, with the source, the task and the worker, never the password, host or user.
- A data source that cuts a statement off for taking too long now says "took too long to answer", not "could not be reached".

### For tenant developers

- A data source can name the worker pool that reads it with `worker:`, for a database only a worker in a particular place can reach. Without it, the default pool reads it. Apps, its pages and scripts' `uses.sources` still reach it from the instance.
- The data source's **User** field now advises a user that may only read (`select`) for a source that extract models copy from: a worker is given its password for each copy.
