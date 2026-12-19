---
"@volvel/sdk": minor
---

### For operators

- **A problem with one schedule no longer holds up the others.**
  Sometimes the scheduler cannot find a schedule's next time. The run that is due still starts. Then
  the schedule moves on to a later time that the scheduler finds, and the other schedules that are
  due fire.
- **The schedule keeps its problem, and its tenant sees it.**
  The console shows the problem where it says why a trigger did not start a run.
- **One tick of the scheduler ends after 20 seconds.**
  The schedules that are still due fire at the next tick.
- **Previews of schedule times have a limit for each person.**
  The schedule preview, the next runs of a model and the value of an expression take 240 requests a
  minute from one signed-in person. Before, the value of an expression had this limit for each
  address.

### For tenant developers

- **A time that the clocks skip now fires at the moment the clocks jump.**
  A schedule reads its cron line on the clock of its time zone. On the spring day in London, the
  clocks go from 01:00 to 02:00, so `15 1 * * *` in `Europe/London` now fires at 01:00 UTC. Before,
  it fired at 01:15 UTC.
- **A schedule's times stay in order when the clocks change.**
  A time that the clock shows twice fires once, the first time. A line whose hour is `*` fires each
  real hour. This is also true in zones whose clocks change by 30 minutes or by 2 hours, such as
  `Australia/Lord_Howe` and `Antarctica/Troll`.
- **A deploy checks a schedule for the coming year.**
  A deploy and the schedule preview refuse a cron line if the scheduler finds no next time at some
  point in the next year.
- **`H` in a cron line now keeps one value for each schedule.**
  Before, `H` took a new value each time the scheduler read the line. Now the value comes from the
  schedule's resource and its key, and it stays the same at each run and after each deploy. So two
  schedules with the same line usually run at different times.
- **A deploy checks `H` again when you change a schedule's key.**
  If `H` stands for a value that the line already has, such as `3` in `0 3,H * * *`, the deploy says
  so.
- **The value of `H` changes once, after you upgrade.**
  A schedule that you deployed before keeps its next time. After that run, it uses its new value and
  keeps it.
