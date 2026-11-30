---
"@volvel/sdk": patch
---

### For tenant developers

- **A by-hand start's form is a list, one row per field.** Each row shows the label (with a dot
  when it is required), `trigger · name` and the kind of answer, and for a pick its choices.
  Clicking a row opens its editor beside it (a sheet on a phone): the label, the name in the flow,
  the kind of answer as tiles (Text, Number, Whole no., Yes/no, Date, Pick one, Row of, List,
  More…), and a follow-up question that changes with the kind. Renaming a field updates every step
  that reads it, as one change to undo. Drag a row by its handle, or press Alt+↑/↓ on it, to put the
  fields in order. **Preview** shows the form people will get. A form start uses the same list,
  without Row of and List.
- **A field can be a row of a table.** In YAML, give the field `x-row-of: <table>`; with the SDK,
  `rowOf("<table>")` inside `trigger.manual({ input: z.object({ … }) })`. Start and Test run offer
  that table's rows to pick from, later steps read the field as the table's row id, and a deploy
  refuses a table that is not there. A field can also be a **List** of text or numbers.
- **A schedule is chosen in plain terms.** Hourly, Daily, Weekly or Custom; the days; the time; the
  time zone. The cron line it makes is shown for reference and is edited under Custom, where a line
  that matches a plain choice reads as it. The next three runs are listed in the schedule's zone.
  The Schedules screen uses the same piece.
