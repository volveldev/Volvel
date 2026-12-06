---
"@volvel/sdk": minor
---

### For tenant developers

- **A model can be written in TypeScript.** A code model is a `model` whose rows come from code
  rather than a SELECT: `defineModel({ path, output: z.object({ … }), reads: [orders], async *run(ctx) { … } })`,
  or `<path>.model.yaml` with `language: typescript` beside `<path>.model.ts`, whose default
  export yields the rows and which exports `output`. Its derived table's columns are the fields
  of `output`, in their order: an integer, a number, a boolean, a string (`z.iso.datetime()`,
  `z.iso.date()` and `z.uuid()` become a timestamp, a date and a uuid), or json for an object or
  an array. `volvel build` reads them from the code, so a deploy waits on no worker. `reads`
  names the tables it reads, which put it on the pipeline graph and in order with the other
  models; `connections`, `secrets`, `variables`, `sources`, `worker`, `timeoutSeconds` (900 by
  default, at most 3,600), `memoryMb` (512) and `retries` (none by default, up to 10) are a
  script's. The runs of a code model on a worker come in this release's next steps.
- **One check for both kinds of model.** A model has `sql` or code, never both: a code model's
  field on a SQL model, or `sql` beside `language: typescript`, is refused on its line, as are a
  field of `output` no column can hold (`z.unknown()`), a merge key or a test naming a field
  `output` does not declare, and a table in `reads` the workspace does not have.
- **A date and a bigint in a schema.** `z.date()` is now written as a date-time string and
  `z.bigint()` as an integer wherever the SDK writes JSON Schema, so a script whose `output` has
  a `z.date()` builds instead of failing.
- **`volvel types`** types a code model's derived table by its output, read only, as a SQL
  model's is.
