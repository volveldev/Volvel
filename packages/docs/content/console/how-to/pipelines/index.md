---
title: Pipelines
icon: network
description: How to write a model in the console, choose how it updates and when it runs, describe and test its columns, say who sees its rows, backfill it, take one over from the repository, save a query as a model, and find out why a run failed.
pages:
  - write-a-model-in-the-console
  - choose-how-a-model-updates
  - set-when-a-model-runs
  - describe-a-models-columns
  - test-a-model
  - check-who-sees-a-models-rows
  - backfill-months
  - take-over-a-repository-model
  - save-a-query-as-a-model
  - find-out-why-a-run-failed
---

Guides for models and pipelines in a dev workspace: writing a model and deploying it, setting how it writes and what starts it, describing and testing it, running it and backfilling it, reading a run that failed, and taking over a model that was deployed from the repository. Each page ends with the keys the screen writes, so you can write the same file in the repository.

- [Write a model in the console](write-a-model-in-the-console): make a model from a kind and a name, write its `SELECT`, preview it, and deploy it.
- [Choose how a model updates](choose-how-a-model-updates): pick one of five ways a run writes its table, read what the next run reads, and store its rows by day, week or month.
- [Set when a model runs](set-when-a-model-runs): add schedules, run when what it reads changes, say when it is stale, and run it by hand with what it reads or what reads it.
- [Describe a model's columns](describe-a-models-columns): say what each column holds, choose how a row is shown, and make a column quick to look up.
- [Test a model](test-a-model): add tests, write one in SQL, and try it on the preview before you add it.
- [Check who sees a model's rows](check-who-sees-a-models-rows): write the row rule as a sentence and check it as a person.
- [Backfill months](backfill-months): run a model again over the months, weeks or days you pick, from a grid in UTC.
- [Take over a repository model](take-over-a-repository-model): change in the console a model that was deployed from the repository.
- [Save a query as a model](save-a-query-as-a-model): make a model from the SQL of a query.
- [Find out why a run failed](find-out-why-a-run-failed): read a run that ended **Failed**, **Tests failing** or **Blocked**, and the rows that broke a test.
