---
"@volvel/sdk": minor
---

### For tenant developers

- **A model's test can be a rule written in SQL.** A test of `type: sql` is a SELECT of the rows
  that break a rule, reading the run's rows as `this`: `select … from this where completed > visits`.
  When it gives a row, the run ends "Tests failed" and keeps nothing, so readers keep the last good
  rows. The run's page and `volvel run` say the test's name, what it means, how many rows broke it
  and the first 20 of them. `volvel build`, every deploy and the console's editor check its SQL as
  a model's, and the deploy has Postgres describe it. In the console, choose **A rule in SQL** under
  a model's **Tests**. See "Hold a model's rows to a rule".
