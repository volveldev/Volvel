---
"@volvel/sdk": minor
---

### For operators

- **Workers say which databases they read.** A worker now names, when it asks for work, the
  databases it can read data sources of, and a read of a source (an extract, or reading its tables)
  is given only to a worker that reads that database. A worker older than 0.12 says nothing and is
  given Postgres sources only, as before. The Workers page lists what each worker reads beside its
  version, and so does the new `volvel workers --tenant <slug>`. When workers of a pool are online
  and none of them reads a source's database, its reads wait, and the model run, the extract
  editor, the source's page and the Workers page say so: "No worker of the pool "clinic" reads SQL
  Server sources. Upgrade the worker to 0.12 or later."
