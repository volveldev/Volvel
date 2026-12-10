---
"@volvel/sdk": patch
---

### For tenant developers

- **When it runs is one popover.** The model editor's When it runs opens one popover in place of
  three settings. Its top line says what starts the model ("Runs every hour at :00 and weekdays at
  06:30, Pacific. Anyone can also press Run.") and lists the next runs, merged across its
  schedules, as you edit them. Each schedule reads as a sentence until you open it; ⋯ duplicates or
  removes it. One switch says whether a change to what it reads starts it, with how long it waits
  in minutes. "Call it stale after 2 hours without a good run" names where the workspace's alerts
  go, with a link to change it, or says that nobody is alerted yet. The keys are unchanged:
  `triggers` and `freshness`, as its footer says.
- **Schedules offer Every Month, and say Cron.** Wherever a schedule is set (a flow's schedule
  start, a schedule, a model), it is Every Hour, Day, Week, Month or Cron, with the days as
  buttons and a Weekdays shortcut. Time zones are listed with their names ("Pacific ·
  America/Los_Angeles"). A cron line on one day of the month, such as `0 6 1 * *`, now reads in
  words.
