---
"@volvel/sdk": patch
---

### For operators

- **A chart that compares with the period before draws each earlier figure on the right date.** Before, one day without rows moved the whole dashed line, so days showed the figures of other days. Each figure is now drawn at the same distance from the start of its period. With several lines or side-by-side bars, each has its own dashed line. Stacked bars and areas have one dashed line for the total.
- **A row without a date does not stop "Include periods with nothing".** Before, a chart left out all empty days when one row had no date. The empty days now show as zero, and the rows without a date come last.

### For tenant developers

- **A widget that compares is told which days it covers.** The data of a `summary` input has a new field, `compared`, beside `previous`. It holds the first and last day of the range that the page asks for. The period before has the same number of days and ends the day before that range. Use it to match the rows of `previous` by date, because a day without rows is not in either list.
