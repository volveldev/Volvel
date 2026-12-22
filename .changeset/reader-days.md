---
"@volvel/sdk": patch
---

### For tenant developers

- **A chart by day now uses the reader's day.** A visit at 21:30 on 22 November in Boise now counts on 22 November for a reader in Boise. Before, it counted on 23 November, the day in UTC. This applies to charts, pivots, goals and the trend of a stat, for each period from a day to a year. A bar now shows the same number as the rows behind it. For readers who are not in UTC, the numbers on your charts can change.
- **A day filter on a table over a saved query finds the rows of the reader's day.** Before, it used the day in UTC. A row that showed the chosen day was sometimes left out.
- **A date filter works on a time column of a data source.** Before, a page's date range, a column filter by day and the condition "in the last" gave an error on such a column.
- **Pages with date filters work for readers in India and other places whose time zone has an older name.** Chrome sends the older name, such as `Asia/Calcutta`. Some Postgres servers do not know that name, and the page showed an error.
- **The counts beside a filter's choices use the reader's days.** A dashboard widget that shows figures uses them too, for its range of dates and for its days.
- **The SQL that you write still counts days in UTC.** The `aggregate` route of the API does too. A date column has no time zone, and its days do not move.
