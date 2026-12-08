---
"@volvel/sdk": patch
---

### For tenant developers

- **A run's page says what that run read, not that it copied the whole table.** In 0.11, the
  **Writes** line of an incremental extract's run said "Copies the whole table each run", even
  when it copied only the rows in its watermark window. Now it says the column it read by, the
  lookback and the key it merged on, as in "Copies the rows whose `changed_at` is past the last
  copy, looking back 1 day, merged on `visit_no`." The window it read is on the **Rows read**
  line below. A full extract still says "Copies the whole table each run".
- **An incremental SQL model's run says it replaced its window.** It no longer says "Replaces
  all rows". A partitioned model's run names the whole periods it rewrote, as in "Rewrites whole
  months: November and December 2026", and a backfill's slice names its own. A first run and a
  full refresh still say they read every row.
- **A run is said as it ran.** Each run now keeps the merge key, the column it read by, the
  lookback and the partition grain it ran with. Its page and `volvel run` say these, even after
  the model is changed. The API's model run has them in `reads`. A run made before this release
  kept none of them, so its page says "its key" and gives no lookback.
- **`volvel run` says the lookback and the key.** An incremental model's line reads, for example,
  "Read changed_at from … to …, looking back 1 day. Merged on visit_no."
