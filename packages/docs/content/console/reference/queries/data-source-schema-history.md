---
title: Data source schema history
description: "When Volvel reads a data source's tables, the versions it keeps when one changes, how a change is weighed, and the finding it gives when a change breaks an extract."
subjects: [data-sources, models]
---

A data source is somebody else's database, and its tables change without telling Volvel. A worker reads what a source's tables look like, and Volvel keeps a version of a table each time a read finds it changed. When a change would make an extract fail, it says so before the run does, with what breaks and what to do. Nothing of this is in the repository: it is the instance's record of a database it does not own.

## When a source's tables are read

Every read is a worker's, of the source's catalog, never of its rows. The tables are read:

| When | Which tables |
| --- | --- |
| At a deploy | The tables of the extracts deployed, when they changed or have not been read in the workspace, and those with an open finding |
| At each extract run | The run's own table, from the check the run makes in its read, at no extra cost to the source |
| Every 6 hours | The tables the workspace's deployed extracts copy. An operator sets the interval with `SOURCE_SCHEMA_READ_HOURS`, 1 to 168 |
| When a person asks | **Read the tables again** in the extract editor and on a source reached by workers only, `volvel sources read <path>`, or the assistant |

A table no extract copies is read only when a person asks. Its changes are kept, and make no finding.

## The versions

A read that finds a table as its last version has it changes nothing but when the table was last seen. A read that finds it different keeps a new version: the whole description, what changed since the version before, when it was first and last seen, and what asked (`deploy`, `run`, `schedule`, `person`). A table gone is a version of its own, and so is a table back. Every version of the last 400 days is kept, and at least the last 20 of each table.

An extract's run reads its table as the version its deploy built from, not the newest read: a change reaches the workspace's table only through a deploy.

## How a change is weighed

A column is compared in the workspace's terms: the type it becomes and how it is converted ([Data source kinds and types](data-source-kinds-and-types#what-a-column-becomes)), and its type as the source writes it.

| Change | For a column an extract copies | Said |
| --- | --- | --- |
| A column added | Offered | "New column `vet_note` (text). Deploy the extract again to copy it.", or "Add it to `columns:` to copy it." when the extract lists its columns |
| A column dropped | Breaks the extract | "`status` is gone." |
| Retyped to another type or conversion | Breaks the extract | "`fee_amt` is now `varchar(12)` (text); it was `numeric(9,2)` (number)." |
| Retyped to the same type and conversion | A note | "`visit_no` is now `bigint`; it was `int`. Its column holds it as before." |
| May now be empty, or no longer | A note | "`notes` may now be empty." |
| Its key changed | A note | "Its key is now `code`; it was `id`." |
| The table gone | Breaks the extract | "The table `visit` is gone from old-records." |

A rename is a drop and an add. When exactly one copied column went and one of the same type came, the finding offers the extract's `rename:`.

## The finding

When a change breaks an extract, each SQL model downstream is checked against the extract's table as a deploy would make it from the new version, in a transaction that is always rolled back. The finding says, in one set of words wherever it is shown:

- the headline, "<source> changed on <day> at <time> UTC, and it breaks <extract>.";
- each change that breaks it;
- "The extract's next run will fail.", then the models a deploy would break, each with Postgres's own words, or "No model downstream breaks: deploying it again takes the change.", and the models not checked: those that read a model that breaks, and code models;
- what to do: "Deploy again.", "Change the models, then deploy again.", the `rename:` to add, or, for a table gone, "Bring the table back, or change <extract> to copy another."

| Where | What |
| --- | --- |
| The source's page | The findings at the top, under "Changes that break an extract" |
| The extract's editor | The finding, with what to do |
| A broken model's editor | "A change in <source> breaks this model: <Postgres's words>" |
| The pipeline graph | The extract and the models that break are marked, in the graph and its list view |
| The deploy review and `volvel deploy` | A line on the extract and on each model downstream |
| The workspace's failure alert | Sent once per finding |
| `volvel sources [<path>]`, `GET …/data-source-schemas/<path>` | The source's tables as last read, their versions, newest first, and the open findings |

A finding closes when the extract is deployed again, the change is undone, the extract is removed or the source is unbound. A newer change that breaks the same extract replaces it.

## Related

- [Data source kinds and types](data-source-kinds-and-types)
- [Copy a data source's table](../../../develop/how-to/pipelines/copy-a-data-source-table)
- [Flags, environment and exit codes](../../../develop/reference/command-line/flags-and-exit-codes): `volvel sources` and `sources read`.
