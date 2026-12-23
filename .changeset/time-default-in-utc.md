---
"@volvel/sdk": patch
---

### For operators

- **Is your Postgres set to a time zone other than UTC? Then look at the first deploy review of each workspace.** The default of a timestamp column can be written with no zone, such as `2026-03-04`. Before, Volvel read it in the time zone of the database server. Now it is UTC. The next deploy to a workspace corrects the defaults that are already in the database, and its review names each one. If a table is in use then, the review says so, and the deploy after that corrects it. Rows that are already stored do not change.
- **On such a server, an extract that looks back a number of days now looks back 24 hours for each day.** Before, a day was 23 or 25 hours long when the clocks changed in it.

### For tenant developers

- **The default of a timestamp column with no zone is always UTC.** Before, a database server set to Los Angeles stored `2026-03-04` as 08:00 UTC. Now it is 00:00 UTC. This only changes something if your database server is not set to UTC. Ask your operator if you do not know. Rows that got the old default keep it, so look at them and correct them if you need to. To choose another zone, write it in the default: `2026-03-04T00:00:00-08:00`.
