---
"@volvel/sdk": patch
---

### For tenant developers

- **A model's tests read as sentences, with their last result.** On the model editor's Tests tab,
  each test says what it holds ("`day` is never empty", "Each `day` + `clinic` appears once",
  "`clinic` is northside, riverside or hilltop") and how its last run went: passed, failed with
  how many rows broke it (and the rows), or not run yet. A run's page and a derived table's Tests
  say a test in the same words. A new test is picked from **+ Test** (Not empty, Unique, One of,
  Points to, SQL) and made in place, offered only the columns it fits; One of offers the values
  of the preview with their counts.
- **A test in SQL can be tried before you add it.** **Try it** runs it on the preview and says
  how many rows break it, or Postgres's error on its line. **Run tests on the preview** tries
  every test at once. Both read the rows you can see, over the whole result.
- **Tests the key already guarantees are pointed out.** A `unique` on exactly a merge's or a
  history's key says "the key already makes this true". It is still allowed.
