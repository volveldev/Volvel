# Run log: develop/how-to/pipelines/keep-the-history-of-a-table.md

- Instance, CLI, tenant and repository as in [copy-a-data-source-table](copy-a-data-source-table.md): http://localhost:8532 at commit `80398e30`, `--tenant docs-ingest --workspace dev` for `--tenant fernhill --workspace sandbox`. The workspace's `clinics` (Fernhill's table file) was given Fernhill's three clinics through `POST …/rows/clinics`: Northside 08:00–18:00, Saturday 12:00; Riverside 08:30–18:30, 12:30; Hilltop 09:00–17:00, closed Saturdays.
- The file is Fernhill's `platform/practice/clinic_hours.model.yaml`; the page shortens its description and leaves out its column notes.

## The steps as followed

1. Copied the file. `volvel deploy --preview`: `A new derived table: it keeps each version of its rows on `clinic`, and is empty until its first run.` and `Nothing reads it.`
2. `volvel deploy`, then `volvel run practice/clinic_hours`: `3 inserted, 0 updated, 0 deleted.`, exit 0.
3. Changed Hilltop's `saturday_closes` to `13:00` (and its phone, which the SELECT does not read) with `PATCH …/row/<id>/clinics`, in place of the console's table screen the page names. Ran again: `1 inserted, 0 updated, 0 deleted.`
4. Read the rows: Hilltop's first version with `valid_to` set and `is_current` false, its second with `saturday_closes 13:00`, `valid_to` empty and `is_current` true; the times on the page are those of this run.
5. On Fernhill's own sandbox, the same change and run with `--json`: `rows` held `"closed": 1, "gone": 0`. Hilltop was put back and run again.

## Not run

- The query of "what was true on a day" was read, not run.
- `history.at`, `history.gone: keep`, a key given twice and a merge turned into a history: read from `apps/control-plane/src/kernel/data/model-run.ts:870-900` and `.changeset/pipelines-523.md`.
- The table's page (**Current versions only**): walked for the pull request, not for this page.
