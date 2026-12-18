---
"@volvel/sdk": minor
---

### For operators

- **One schedule's problem does not hold up another's.** Sometimes the scheduler does not find a schedule's next time. The run that is due starts. The scheduler then keeps the problem on that schedule, moves the schedule on to a later time that it finds, and fires the other schedules that are due. The schedule's tenant sees the problem where the console shows why a trigger did not start a run. One tick of the scheduler ends after 20 seconds. The schedules that are still due fire at the next tick.
- **The previews of a schedule's times have a limit for each person.** The schedule preview, the next runs of a model and the value of an expression take 240 requests a minute from one signed-in person. Before, the value of an expression had this limit for each address.

### For tenant developers

- **A time that the clocks skip now fires when the clocks land.** A schedule reads its cron line on the clock of its time zone. For example, on the spring day in London the clocks go from 01:00 to 02:00. On that day, `15 1 * * *` in `Europe/London` fires at 01:00 UTC. Before, it fired at 01:15 UTC.
- **A schedule's times go forward when the clocks change.** A time that the clock shows twice fires once, the first time. A line whose hour is `*` fires each real hour. This is true also in zones whose clocks change by 30 minutes or by 2 hours, such as `Australia/Lord_Howe` and `Antarctica/Troll`.
- **A deploy checks a schedule for the coming year.** A deploy and the preview of a schedule's times refuse a cron line when the scheduler does not find a next time at some point in the next year.
- **`H` in a cron line keeps one value for each schedule.** Before, `H` took a new value each time the scheduler read the line. Now a schedule keeps the same minute or hour at each run and after each deploy. The value comes from the schedule's resource and its key. Thus two schedules with the same line usually run at different times. When you change the key, the deploy checks the line again. If `H` stands for a value that the line already has, such as `3` in `0 3,H * * *`, the deploy says so.
- **The value of `H` changes once when you upgrade.** A schedule that you deployed before keeps its next time. After that run, it uses its new value, and keeps it.
