---
"@volvel/sdk": minor
---

### For tenant developers

- **Fernhill has an outside database to read.** The example declares a data source, `old-records`: the records of VetBase, the practice system Fernhill used before, with its clients, pets, about 3,200 visits and 2,800 payments from 2019 to 2023, in that system's own names, money in `numeric` dollars and times without a time zone. Its seed makes the database beside the dev stack's own, with a role that may only read it, and binds it in both workspaces. On an instance that cannot reach a Postgres on your machine, the seed says so and leaves the data source not set up. The VetSupply stand-in also lists its orders as JSON pages, at `GET /vetsupply/orders`. The example's README says what is in both.
