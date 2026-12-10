import { Type } from "typebox";

/**
 * What every list of a source's tables says of how to copy each (#672): about how many rows it
 * holds, the column that says when a row changed, and the copy mode that suits it, with why. The
 * table routes of the instance's reads, the workers' reads and the schema history give the same.
 */
export const CopyFactsFields = {
  rows: Type.Optional(
    Type.Union(
      [
        Type.Object({
          estimate: Type.Integer({ minimum: 0 }),
          exact: Type.Literal(false),
        }),
        Type.Null(),
      ],
      {
        description:
          "About how many rows it holds, from the engine's catalog, never counted: Postgres's `reltuples`, MySQL's `TABLE_ROWS`, SQL Server's partition statistics. Null when the catalog has no figure (a Postgres table never analyzed, a view). For a source workers read, as of their last read. Absent when the worker that read it does not say (older than 0.12.2).",
      },
    ),
  ),
  changes: Type.Union(
    [
      Type.Object({
        column: Type.String({ description: "Its name in the source." }),
        type: Type.String({ description: "Its type as the source names it." }),
        zone: Type.Optional(
          Type.Literal(true, {
            description:
              "A time without a time zone: read as UTC unless the extract names its zone under `zones`.",
          }),
        ),
      }),
      Type.Null(),
    ],
    {
      description:
        "The column that says when a row changed: a time never empty named `updated_at`, `modified_at`, `last_modified`, `changed_at` or `updatedAt` (any case), or one the engine sets on every change (MySQL's `ON UPDATE CURRENT_TIMESTAMP`). Null when it has none.",
    },
  ),
  suggestion: Type.Union(
    [
      Type.Object({
        copy: Type.Literal("changed"),
        by: Type.String({ description: "`incremental.by`, by the source's name." }),
        key: Type.Array(Type.String(), {
          minItems: 1,
          maxItems: 1,
          description: "`writeMode: merge` on this `mergeKey`, by the source's name.",
        }),
        reason: Type.String(),
        nameZone: Type.Optional(
          Type.Literal(true, {
            description:
              "The change column has no time zone: its zone is for a person to name under `extract.zones`. Until then it is read as UTC.",
          }),
        ),
      }),
      Type.Object({ copy: Type.Literal("whole"), reason: Type.String() }),
    ],
    {
      description:
        "How it is best copied, and why: only changed rows when it has a key and a change column, else the whole table. The names are the source's; an extract's derived table names a source's `updated_at` otherwise (`rename`).",
    },
  ),
};
