import { fc, PROPERTY_TIMEOUT, runs } from "@volvel/manifest/testing";
import { expect, test } from "vitest";
import { checkModels, type ModelInput, modelProblemText } from "./models.js";
import { anyQuery } from "./testing/queries.js";

const PATHS = ["a", "b", "sales/daily", "sales/by-day", "c/d/e", "f"];
/** What a model reads: other models, itself, tables, and names nothing has. */
const names = fc.constantFrom(...PATHS, "loans", "orders", "nothing", "sales/dail");
const select = fc.oneof(
  {
    weight: 8,
    arbitrary: fc.array(names, { maxLength: 3 }).map((from) => {
      const joined = from.map((name, at) => `"${name}" as t${at}`).join(" cross join ");
      return `select 1 as id, 'x' as name${joined ? `\nfrom ${joined}` : ""}`;
    }),
  },
  { weight: 1, arbitrary: anyQuery },
  {
    weight: 1,
    arbitrary: fc.constantFrom("", "select", "delete from loans", "select 1 as id, 2 as id"),
  },
);
const more = fc.record(
  {
    writeMode: fc.constantFrom("replace", "merge"),
    mergeKey: fc.constantFrom(["id"], ["gone"], []),
    history: fc.constant({}),
    display: fc.constantFrom("name", "gone"),
  },
  { requiredKeys: [] },
);
const body = fc.oneof(
  { weight: 4, arbitrary: fc.tuple(select, more).map(([sql, rest]) => ({ sql, ...rest })) },
  {
    weight: 1,
    arbitrary: fc.tuple(fc.uniqueArray(names, { maxLength: 3 }), more).map(([reads, rest]) => ({
      language: "typescript",
      reads,
      output: {
        type: "object",
        properties: { id: { type: "integer" }, name: { type: "string" } },
        required: ["id"],
      },
      ...rest,
    })),
  },
  {
    weight: 1,
    arbitrary: more.map((rest) => ({ extract: { source: "crm", table: "orders" }, ...rest })),
  },
);
const workspace = fc
  .uniqueArray(fc.constantFrom(...PATHS), { minLength: 1 })
  .chain((paths) =>
    fc.tuple(
      ...paths.map((path) => body.map((one) => ({ path, body: one }) as unknown as ModelInput)),
    ),
  )
  .chain((models) =>
    fc.tuple(fc.constant(models), fc.shuffledSubarray(models, { minLength: models.length })),
  );

const scope = { tables: new Set(["loans", "orders"]) };
/** The answer, without the order the problems and the models are listed in: that is the files'. */
const answer = async (models: readonly ModelInput[]) => {
  const { problems, graph } = await checkModels(models, scope);
  return {
    problems: problems.map(modelProblemText).sort(),
    models: [...graph.models].sort((a, b) => (a.path < b.path ? -1 : 1)),
    edges: graph.edges.map(({ from, to }) => `${from} -> ${to}`).sort(),
    order: graph.order,
  };
};

test(
  "models are answered the same in whatever order their files come",
  () =>
    fc.assert(
      fc.asyncProperty(workspace, async ([models, shuffled]) => {
        expect(await answer(shuffled)).toEqual(await answer(models));
      }),
      runs(100),
    ),
  PROPERTY_TIMEOUT,
);
