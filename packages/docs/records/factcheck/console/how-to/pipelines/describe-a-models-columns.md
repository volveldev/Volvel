# Fact-check record: console/how-to/pipelines/describe-a-models-columns

Code as of commit `59ff3e24` (branch build/686-pipelines-docs), 2026-12-10. Paths: CO = `apps/console/src`, CP = `apps/control-plane/src`. Written by the page's writer, who ran every step on a throwaway Fernhill instance (`http://localhost:8686`, as Maya Brooks). A second agent has not yet checked it, so each row says "writer, walked" until one does. See `packages/docs/records/runs/console/how-to/pipelines/describe-a-models-columns.md`.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The tab strip: **Columns**, with "N of M described"; columns **Column**, **Type**, **What it holds**, **Shown as**, **Look up fast**, **Tests**, **Access** | CO/pipelines/ModelColumns.tsx; seen in the run | writer, walked 2026-12-10 | holds |
| "Preview to see each column's type." before a preview | CO/pipelines/ModelColumns.tsx:783 | writer, walked 2026-12-10 | holds |
| The empty cell says "Say what one row of it holds"; Enter or leaving keeps it, Esc puts it back; up to 500 characters | CO/pipelines/ModelColumns.tsx:30; `content/console/reference/screens/build/model-editor.md` (Columns); description keep seen in the run | writer, walked 2026-12-10 | holds |
| The rail says "3 columns, 1 described" | seen in the run; CO/pipelines/ModelRail.tsx | writer, walked 2026-12-10 | holds |
| **Shown as** is a radio per column labeled "Show a row as *column*"; non-text says "not text" | CO/pipelines/ModelColumns.tsx:619, 626 | writer, walked 2026-12-10 | holds |
| **Look up fast** is a checkbox labeled "Look rows up by *column* fast"; a key column has none; it writes a one-column entry of `indexes` (`- - paid_cents`) | CO/pipelines/ModelColumns.tsx:659; seen in the run (File view) | writer, walked 2026-12-10 | holds |
| An index of several columns shows once under the table: "Looked up fast together: … · set in the file" | CO/pipelines/ModelColumns.tsx:957 | writer, walked 2026-12-10 | holds |
| A column's **Test** control is "Add a test on *column*" and offers **Not empty**, **Unique**, **One of** for a text column; the chip shows the test | CO/pipelines/ModelColumns.tsx:704; seen in the run | writer, walked 2026-12-10 | holds |
| A column with no description reads "Not described" (read only) | CO/pipelines/ModelColumns.tsx:225; seen in the run | writer, walked 2026-12-10 | holds |
| "Not in the SQL · Remove" for a column the file names and the SQL does not give | CO/pipelines/ModelColumns.tsx:580; not seen in the run | writer, walked 2026-12-10 | holds |
| A `uuid` column's **Type** cell sets `references` | `content/console/reference/screens/build/model-editor.md` (Columns); not run: Fernhill's models have no `uuid` column | writer, walked 2026-12-10 | holds |
| "Volvel adds id, created_at and updated_at. Types come from the SQL; cast a column there to change it." and "Writes columns · display · indexes · tests" | CO/pipelines/ModelColumns.tsx:980; CO/pipelines/ModelEditors.tsx:15; seen in the run | writer, walked 2026-12-10 | holds |
| Fernhill's `revenue/daily_by_clinic` has four of five columns described, `display: clinic` | examples/fernhill/platform/revenue/daily_by_clinic.model.yaml:columns, display; seen in the run ("invoices Not described") | writer, walked 2026-12-10 | holds |
