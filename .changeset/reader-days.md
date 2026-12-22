---
"@volvel/sdk": patch
---

### For tenant developers

- **A chart by day now uses the reader's day.** A visit at 21:30 on 22 November in Boise is counted on 22 November for a reader in Boise. Before, it was counted on the UTC day, which was 23 November. This applies to charts, pivots, goals and the trend of a stat, by day, week, month, quarter or year. The number on a bar and the number of rows behind it are now the same. The numbers on your charts can change for readers who are not in UTC.
- **A day filter on a table over a saved query finds the rows of the reader's day.** Before, it used the UTC day, and it could leave out a row that showed the chosen day.
- **A date filter on a time column of a data source works.** Before, a page's date range, a column filter by day and the condition "in the last" gave an error on such a column.
- **The counts beside a filter's choices use the reader's days.** So does a dashboard widget of figures, for its range of dates and for its periods of a day.
- **What stays in UTC.** The SQL that you write, and the `aggregate` route of the API, count days in UTC as before. A date column has no time zone, and its days do not move.
