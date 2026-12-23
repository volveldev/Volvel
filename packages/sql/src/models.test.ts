import { modelKind, modelPlace, parseResourceFiles, renderResourceFiles } from "@volvel/manifest";
import { describe, expect, test } from "vitest";
import {
  checkModels,
  incrementalLookback,
  type ModelInput,
  type ModelScope,
  modelProblemText,
  modelsOf,
  nearestNames,
} from "./models.js";

const tables: ModelScope = { tables: new Set(["orders", "customers", "sales/regions"]) };
const model = (path: string, sql: string, more: Partial<ModelInput["body"]> = {}): ModelInput => ({
  path,
  body: { sql, ...more },
});
const messages = async (models: ModelInput[], scope = tables) =>
  (await checkModels(models, scope)).problems.map(modelProblemText);

describe("a problem that quotes the SQL", () => {
  test("is marked verbatim, so Markdown shows it as text; the check's own words are not", async () => {
    const { problems } = await checkModels(
      [
        { path: "a", body: { sql: 'select x "a`b[c" "d`e[f"' } },
        { path: "b", body: { sql: "select 1 as id", writeMode: "merge" } },
      ],
      { tables: new Set(), anyTable: true },
    );
    const quoting = problems.find((one) => one.model === "a");
    expect(quoting).toMatchObject({ verbatim: true });
    expect(quoting?.message).toContain('"d`e[f"');
    expect(problems.filter((one) => one.model === "b").every((one) => !one.verbatim)).toBe(true);
  });
});

describe("what a model may be", () => {
  test("one SELECT over tables and other models' tables passes, and the graph is read from the SQL", async () => {
    const { problems, graph } = await checkModels(
      [
        model(
          "sales/weekly",
          "select date_trunc('week', day) as week, sum(total) as total from \"sales/daily\" group by 1",
        ),
        model(
          "sales/daily",
          "select o.created_at::date as day, c.region, sum(o.amount) as total\nfrom orders o join customers c on c.id = o.customer\ngroup by 1, 2",
          { writeMode: "merge", mergeKey: ["day", "region"] },
        ),
        model("top", 'with w as (select * from "sales/weekly") select week, total from w'),
      ],
      tables,
    );
    expect(problems).toEqual([]);
    expect(graph.order).toEqual(["sales/daily", "sales/weekly", "top"]);
    expect(graph.edges).toEqual([
      { from: "sales/daily", to: "sales/weekly" },
      { from: "sales/weekly", to: "top" },
    ]);
    const daily = graph.models.find((one) => one.path === "sales/daily");
    expect(daily).toMatchObject({ folder: "sales", writeMode: "merge" });
    expect(daily?.inputs).toEqual([
      { name: "orders", line: 2, column: 6, kind: "table" },
      { name: "customers", line: 2, column: 20, kind: "table" },
    ]);
    // A name a WITH defines is not a table it reads.
    expect(graph.models.find((one) => one.path === "top")?.inputs.map((one) => one.name)).toEqual([
      "sales/weekly",
    ]);
    expect(graph.models.find((one) => one.path === "top")?.folder).toBe("");
  });

  test("each node says the columns its SELECT gives, when that is known without the database", async () => {
    const { graph } = await checkModels(
      [
        model("a", "select amount, region as area, sum(amount) as total from orders group by 1, 2"),
        model("b", "select * from orders"),
      ],
      tables,
    );
    expect(graph.models.find((one) => one.path === "a")?.columns).toEqual([
      "amount",
      "area",
      "total",
    ]);
    expect(graph.models.find((one) => one.path === "b")?.columns).toBeUndefined();
  });

  test("SQL a query may not run is refused with a query's reasons, on its line", async () => {
    expect(await messages([model("a", "select 1 as one;\ndelete from orders")])).toEqual([
      "a (model): /body/sql: One query at a time: this holds several.",
    ]);
    expect(await messages([model("a", "select pg_sleep(1) as s from orders")])).toEqual([
      "a (model): /body/sql line 1, column 8 of the SQL: The function pg_sleep() is not one a query may call. Aggregates, window functions and the functions for numbers, text, dates, arrays and JSON are.",
    ]);
    expect(await messages([model("a", "select id as x from orders where $1")])).toEqual([
      "a (model): /body/sql: A model is given nothing when it runs, so its SQL takes no parameters: it uses $1.",
    ]);
  });

  test("an unknown table is said where it is named, with the names nearest it", async () => {
    expect(await messages([model("a", "select id as x\nfrom ordrs join regions on true")])).toEqual(
      [
        'a (model): /body/sql line 2, column 6 of the SQL: There is no table "ordrs" in this workspace, and no model builds one. Did you mean "orders"? A table is named by its path, in double quotes when it has a "/" or a "-".',
        'a (model): /body/sql line 2, column 17 of the SQL: There is no table "regions" in this workspace, and no model builds one. Did you mean "sales/regions"? A table is named by its path, in double quotes when it has a "/" or a "-".',
      ],
    );
    expect(nearestNames("zzz", ["orders"])).toEqual([]);
  });

  test("a model may not read its own table, and models may not read each other in a circle", async () => {
    expect(await messages([model("a", "select x from a")])).toEqual([
      'a (model): /body/sql line 1, column 15 of the SQL: A model may not read the table it builds, "a". Read the tables its rows come from.',
    ]);
    const circle = await messages([
      model("p/a", 'select x from "p/c"'),
      model("p/b", 'select x from "p/a"'),
      model("p/c", 'select x from\n"p/b"'),
      model("p/d", 'select x from "p/c"'),
    ]);
    expect(circle).toEqual([
      'p/a (model): /body/sql line 1, column 15 of the SQL: Models may not read each other in a circle: "p/a" reads "p/c", which reads "p/b", which reads "p/a". One of them has to read what the others read, not their tables.',
      'p/b (model): /body/sql line 1, column 15 of the SQL: Models may not read each other in a circle: "p/b" reads "p/a", which reads "p/c", which reads "p/b". One of them has to read what the others read, not their tables.',
      'p/c (model): /body/sql line 2, column 1 of the SQL: Models may not read each other in a circle: "p/c" reads "p/b", which reads "p/a", which reads "p/c". One of them has to read what the others read, not their tables.',
    ]);
    const { graph } = await checkModels(
      [
        model("p/a", 'select x from "p/b"'),
        model("p/b", 'select x from "p/a"'),
        model("q", "select 1 as x"),
      ],
      tables,
    );
    expect(graph.order).toEqual(["q"]);
  });

  test("a model may not have a custom table's path, and a merge has a key", async () => {
    expect(await messages([model("orders", "select 1 as x")])).toEqual([
      "orders (model): /path: \"orders\" is a custom table's path. A model builds the table at its own path, so it may not have a table's: give the model another path, or remove the table.",
    ]);
    expect(await messages([model("a", "select 1 as x", { writeMode: "merge" })])).toEqual([
      "a (model): /body/mergeKey: A merge needs a key: the columns that say which row a row of the SELECT is, as `mergeKey: [day, region]`.",
    ]);
    expect(
      await messages([model("a", "select 1 as x", { writeMode: "append", mergeKey: ["x"] })]),
    ).toEqual([
      "a (model): /body/mergeKey: Only a merge or a history takes a key. This model appends its rows: take `mergeKey` out, or make it `writeMode: merge`.",
    ]);
  });

  test("a history has a key, gives none of its own columns, and names what it tracks among what it gives (#523)", async () => {
    expect(await messages([model("a", "select 1 as x", { writeMode: "history" })])).toEqual([
      "a (model): /body/mergeKey: A history needs a key: the columns that say which row a row of the SELECT is, so that its versions are kept together, as `mergeKey: [code]`.",
    ]);
    expect(
      await messages([
        model("a", "select 1 as x, 2 as valid_from, now() as at_time", {
          writeMode: "history",
          mergeKey: ["x"],
          history: { at: "at_time", track: ["x", "at_time", "is_current", "nope"] },
        }),
      ]),
    ).toEqual([
      "a (model): /body/history/track/0: `x` is part of the key, which says which row a row is: a change to it is another key, not a new version. Take it out of `track`.",
      "a (model): /body/history/track/1: `at_time` dates a change (`at`), so tracking it would open a version every time a row is read again. Take it out of `track`.",
      "a (model): /body/history/track/2: `is_current` is a column Volvel writes for each version. Take it out of `track`.",
      "a (model): /body/sql line 1, column 16 of the SQL: `valid_from` is a column Volvel writes for each version of a history model's rows. Give this one another name with AS.",
      "a (model): /body/history/track/3: names `nope`, which the SELECT does not give. It gives `x`, `valid_from`, `at_time`.",
    ]);
    // Other modes may give the names, and may not say how versions are kept.
    expect(
      await messages([model("a", "select 1 as valid_from", { history: { gone: "keep" } })]),
    ).toEqual([
      "a (model): /body/history: Only a history model keeps versions. Take `history` out, or make it `writeMode: history`.",
    ]);
    // Its indexes and tests may name the three.
    expect(
      await messages([
        model("a", "select 1 as x", {
          writeMode: "history",
          mergeKey: ["x"],
          indexes: [["x", "valid_from"]],
          tests: [{ type: "not_null", column: "valid_from" }],
        }),
      ]),
    ).toEqual([]);
  });

  test("the columns it gives are named, once, with names a column may have", async () => {
    expect(
      await messages([
        model(
          "a",
          'select 1, id, amount as "Total", amount, amount as created_at, count(*), now()\nfrom orders',
        ),
      ]),
    ).toEqual([
      "a (model): /body/sql line 1, column 8 of the SQL: This column has no name. Name it with AS, as the derived table's column is to be called: `… as total`.",
      "a (model): /body/sql line 1, column 11 of the SQL: `id` is a column every derived table has of its own. Give this one another name with AS.",
      'a (model): /body/sql line 1, column 15 of the SQL: "Total" cannot be a column\'s name: a name is small letters, digits and `_`, from a letter, at most 55. Name it with AS.',
      "a (model): /body/sql line 1, column 42 of the SQL: `created_at` is a column every derived table has of its own. Give this one another name with AS.",
    ]);
    expect(await messages([model("a", "select amount, o.amount from orders o")])).toEqual([
      "a (model): /body/sql line 1, column 16 of the SQL: The SELECT gives `amount` twice. Name one of them otherwise with AS.",
    ]);
    // What a star gives is the database's to say, when the model is deployed.
    expect(await messages([model("a", "select *, 1 from orders")])).toEqual([]);
    // A set operation is named by its first SELECT; a cast and a CASE by what is inside.
    expect(
      await messages([
        model(
          "a",
          "select amount::text, case when true then 1 else 2 end, coalesce(1, 2) from orders union all select 1, 2, 3",
        ),
      ]),
    ).toEqual([]);
  });

  test("every column the body names is one the SELECT gives", async () => {
    expect(
      await messages([
        model(
          "a",
          "select region, sum(amount) as total, max(customer) as customer from orders group by 1",
          {
            writeMode: "merge",
            mergeKey: ["regoin"],
            columns: { totl: { description: "x" }, customer: { references: "customers" } },
            display: "region",
            indexes: [["total", "nope"]],
            rules: { type: "owner", column: "owner" },
            tests: [
              { type: "not_null", column: "region" },
              { type: "unique", columns: ["region", "day"] },
            ],
          },
        ),
      ]),
    ).toEqual([
      "a (model): /body/mergeKey/0: names `regoin`, which the SELECT does not give. Did you mean `region`? It gives `region`, `total`, `customer`.",
      "a (model): /body/columns/totl: names `totl`, which the SELECT does not give. Did you mean `total`? It gives `region`, `total`, `customer`.",
      "a (model): /body/indexes/0/1: names `nope`, which the SELECT does not give. It gives `region`, `total`, `customer`.",
      "a (model): /body/rules/column: names `owner`, which the SELECT does not give. It gives `region`, `total`, `customer`.",
      "a (model): /body/tests/1/columns/1: names `day`, which the SELECT does not give. It gives `region`, `total`, `customer`.",
    ]);
  });

  test("references, rules and triggers say what a derived table can be", async () => {
    expect(
      await messages([
        model("a", "select 1 as x", {
          columns: { x: { references: "b" } },
          rules: { type: "rules", rules: [{ allow: "write", when: { everyone: true } }] },
          triggers: [
            { type: "manual" },
            { type: "inputs", quietSeconds: 120, longestWaitSeconds: 60 },
            { type: "inputs" },
          ],
          tests: [{ type: "references", column: "x", table: "nowhere" }],
        }),
        model("b", "select 1 as y"),
      ]),
    ).toEqual([
      'a (model): /body/columns/x/references: "b" is the table a model builds. Nothing may refer to a derived table: its rows are made again, with new IDs, when the model runs.',
      "a (model): /body/rules/rules/0/allow: A derived table is written only by its model, so a rule of it allows `read`.",
      "a (model): /body/triggers/2: A model has one `inputs` trigger at most.",
      "a (model): /body/triggers/0: `manual` says that only a person, the CLI or the API starts the model, so it is the only trigger. Take it out to keep the others.",
      "a (model): /body/triggers/1/longestWaitSeconds: The longest wait is shorter than the quiet time, so the model would never wait for its inputs to be quiet. Make it as long as `quietSeconds` at least.",
      'a (model): /body/tests/0/table: There is no table "nowhere" in this workspace, and no model builds one.',
    ]);
  });

  test("a draft's SQL is checked, and what it names is not", async () => {
    expect(
      await messages([model("a", "select x from not_yet")], { tables: new Set(), anyTable: true }),
    ).toEqual([]);
    expect(
      await messages([model("a", "select x from not_yet where")], {
        tables: new Set(),
        anyTable: true,
      }),
    ).toEqual(["a (model): /body/sql line 1, column 28 of the SQL: syntax error at end of input"]);
  });
});

describe("a model's problem is said on its file's line", () => {
  const file = (sql: string, header = "|", mode = "replace") =>
    `# Daily sales.\nschemaVersion: 1\nbody:\n  description: x\n  sql: ${header}\n${sql}\n  writeMode: ${mode}\n`;
  const placed = async (content: string) => {
    const result = modelPlace("platform/sales/daily.model.yaml", content);
    if (!result || !("place" in result)) throw new Error(JSON.stringify(result));
    const { manifests, problems } = parseResourceFiles([
      { path: "sales/daily.model.yaml", content },
    ]);
    expect(problems).toEqual([]);
    const { models, scope } = modelsOf(manifests, {
      places: new Map([["sales/daily", result.place]]),
      tables: ["orders"],
    });
    return (await checkModels(models, scope)).problems.map(modelProblemText);
  };

  test("a SQL line is the file's line under the block, and its column past the indent", async () => {
    expect(
      await placed(file("    select day,\n      ordrs.total\n    from ordrs", "|", "merge")),
    ).toEqual([
      "platform/sales/daily.model.yaml:9: A merge needs a key: the columns that say which row a row of the SELECT is, as `mergeKey: [day, region]`.",
      'platform/sales/daily.model.yaml:8:10: There is no table "ordrs" in this workspace, and no model builds one. Did you mean "orders"? A table is named by its path, in double quotes when it has a "/" or a "-".',
    ]);
  });

  test("blank lines first, an explicit indent, CRLF, tabs and text that is not ASCII", async () => {
    const at = (content: string) => placed(content).then((lines) => lines[0]);
    expect(await at(file("\n\n    select 1 as x from ordrs"))).toMatch(
      /^platform\/sales\/daily\.model\.yaml:8:24: There is no table "ordrs"/,
    );
    expect(await at(file("      select 1 as x\n    from ordrs", "|2"))).toMatch(
      /^platform\/sales\/daily\.model\.yaml:7:10: There is no table "ordrs"/,
    );
    expect(await at(file("    select 1 as x\n    from ordrs").replace(/\n/g, "\r\n"))).toMatch(
      /^platform\/sales\/daily\.model\.yaml:7:10: There is no table "ordrs"/,
    );
    expect(await at(file("    select\t1 as x,\t'é→' as y from ordrs"))).toMatch(
      /^platform\/sales\/daily\.model\.yaml:6:35: There is no table "ordrs"/,
    );
  });

  test("SQL that is not a literal block is refused on the key's line", () => {
    const folded = "schemaVersion: 1\nbody:\n  sql: >\n    select 1\n    as x\n";
    const plain = "schemaVersion: 1\nbody:\n  description: x\n  sql: select 1 as x\n";
    for (const [content, line] of [
      [folded, 3],
      [plain, 4],
    ] as const) {
      expect(modelPlace("m.model.yaml", content)).toEqual({
        problem: `m.model.yaml:${line}: Write the SQL as a block, \`sql: |\`, with the SQL on the lines below it, so that a problem in it is reported on its line.`,
      });
      expect(parseResourceFiles([{ path: "m.model.yaml", content }]).problems).toEqual([
        `m.model.yaml:${line}: Write the SQL as a block, \`sql: |\`, with the SQL on the lines below it, so that a problem in it is reported on its line.`,
      ]);
    }
  });

  test("the console writes a model's SQL as a block however short, and reads it back the same", () => {
    for (const sql of ["select 1 as x", "select 1 as x\n", "  select 1 as x\nfrom t", "a\r\nb"]) {
      const [written] = renderResourceFiles(
        [{ kind: "model", schemaVersion: 1, path: "m", ownership: "ui", body: { sql } }],
        [modelKind],
      );
      expect(written?.content).toMatch(/sql: \|/);
      const back = parseResourceFiles([written as { path: string; content: string }]);
      expect(back.problems).toEqual([]);
      expect(back.manifests[0]?.body.sql).toBe(sql.replace(/\r\n/g, "\n"));
    }
  });
});

describe("an incremental model (#522)", () => {
  const model = (path: string, body: Record<string, unknown>): ModelInput => ({
    path,
    body: { sql: "select o.amount, o.updated_at as changed_at from orders o", ...body },
  });

  test("reads by a column the SELECT gives, and never appends", async () => {
    const { problems } = await checkModels(
      [
        model("sales/rows", { incremental: { by: "updated_at" } }),
        model("sales/log", { writeMode: "append", incremental: { by: "changed_at" } }),
        model("sales/ok", { incremental: { by: "changed_at", lookback: "2 days" } }),
      ],
      tables,
    );
    expect(problems.map((one) => [one.model, one.field])).toEqual([
      ["sales/rows", "/body/incremental/by"],
      ["sales/log", "/body/incremental"],
    ]);
  });

  test("takes a lookback that fits the column's type, with a day by default", () => {
    expect(incrementalLookback({ by: "t" }, "timestamp")).toEqual({
      lookback: { type: "timestamp", interval: "1 days" },
      problems: [],
    });
    expect(incrementalLookback({ by: "t", lookback: "6 hours" }, "timestamp")).toMatchObject({
      lookback: { interval: "6 hours" },
    });
    expect(incrementalLookback({ by: "d", lookback: "2 weeks" }, "date")).toMatchObject({
      lookback: { type: "date", days: 14 },
    });
    expect(incrementalLookback({ by: "n", lookback: 500 }, "integer")).toMatchObject({
      lookback: { type: "integer", by: 500 },
    });
    const said = (found: ReturnType<typeof incrementalLookback>) =>
      found.problems.map((one) => `${one.field}: ${one.message}`);
    expect(said(incrementalLookback({ by: "n" }, "integer"))[0]).toContain(
      "/body/incremental/lookback: `n` is an integer, which has no lookback of its own",
    );
    expect(said(incrementalLookback({ by: "n", lookback: "1 day" }, "integer"))[0]).toContain(
      "its lookback is a number",
    );
    expect(said(incrementalLookback({ by: "d", lookback: "6 hours" }, "date"))[0]).toContain(
      "which has no hours",
    );
    expect(said(incrementalLookback({ by: "x" }, "number", "double precision"))).toEqual([
      "/body/incremental/by: `x` is double precision. A model reads past the highest value of a timestamp, a date or an integer column: choose one of those, or cast it, as `x::date`.",
    ]);
  });
});

describe("a partitioned model (#525, decision 0021 §1)", () => {
  const model = (path: string, body: Record<string, unknown>): ModelInput => ({
    path,
    body: { sql: "select o.amount, o.updated_at as changed_at from orders o", ...body },
  });
  const by = { by: "changed_at" };

  test("is incremental, replaces or merges, and keeps only with a partition", async () => {
    const { problems } = await checkModels(
      [
        model("p/ok", { incremental: by, partition: "day", keep: "90 days" }),
        model("p/merged", {
          writeMode: "merge",
          mergeKey: ["changed_at"],
          incremental: by,
          partition: "month",
        }),
        model("p/whole", { partition: "day" }),
        model("p/history", {
          writeMode: "history",
          mergeKey: ["amount"],
          incremental: by,
          partition: "week",
        }),
        model("p/kept", { incremental: by, keep: "24 months" }),
      ],
      tables,
    );
    expect(problems.map((one) => [one.model, one.field])).toEqual([
      ["p/whole", "/body/partition"],
      ["p/history", "/body/partition"],
      ["p/kept", "/body/keep"],
    ]);
    expect(problems[0]?.message).toContain("a partitioned model is incremental");
    expect(problems[1]?.message).toContain("A history is never partitioned");
  });
});

describe("a code model, checked by the same check (decision 0017)", () => {
  const output = (properties: Record<string, unknown>) => ({
    type: "object",
    properties,
    "x-order": Object.keys(properties),
  });
  // What a body says, with `undefined` taking a field out.
  type Said = { [K in keyof ModelInput["body"]]?: ModelInput["body"][K] | undefined };
  const feed = (more: Said = {}, path = "shop/feed"): ModelInput => ({
    path,
    body: {
      language: "typescript",
      entry: "feed",
      output: output({
        order_no: { type: "integer" },
        amount: { type: "number" },
        ordered_at: { type: "string", format: "date-time" },
      }),
      reads: ["customers"],
      ...more,
    } as ModelInput["body"],
  });

  test("may not read incrementally in 0.11: the window narrows a SELECT", async () => {
    const { problems } = await checkModels(
      [feed({ writeMode: "merge", mergeKey: ["order_no"], incremental: { by: "ordered_at" } })],
      tables,
    );
    expect(problems.map((one) => [one.field, one.message.slice(0, 44)])).toEqual([
      ["/body/incremental", "Only a SQL model reads incrementally for now"],
    ]);
  });

  test("its inputs are its `reads` and its columns its output's, so the graph orders it", async () => {
    const { problems, graph } = await checkModels(
      [
        feed({ reads: ["customers", "sales/daily"], writeMode: "merge", mergeKey: ["order_no"] }),
        model("sales/daily", "select region, sum(amount) as total from orders group by 1"),
        model("shop/totals", 'select sum(amount) as total from "shop/feed"'),
      ],
      tables,
    );
    expect(problems).toEqual([]);
    expect(graph.order).toEqual(["sales/daily", "shop/feed", "shop/totals"]);
    const node = graph.models.find((one) => one.path === "shop/feed");
    expect(node).toMatchObject({
      language: "typescript",
      writeMode: "merge",
      columns: ["order_no", "amount", "ordered_at"],
    });
    expect(node?.inputs.map((one) => [one.name, one.kind])).toEqual([
      ["customers", "table"],
      ["sales/daily", "model"],
    ]);
  });

  test("SQL beside code, a code model's field on a SQL model, or neither, is refused", async () => {
    expect(
      await messages([
        feed({ sql: "select 1 as x" }),
        model("b", "select 1 as x", { reads: ["orders"], timeoutSeconds: 60 }),
        { path: "c", body: {} },
      ]),
    ).toEqual([
      "shop/feed (model): /body/sql: A code model's rows come from its code, so it has no `sql`. Take `sql` out, or take `language: typescript` out to make it a SQL model.",
      "b (model): /body/reads: `reads` is only a code model's (`language: typescript`). A SQL model's inputs and columns are its SELECT's: take `reads` out.",
      "b (model): /body/timeoutSeconds: `timeoutSeconds` is only a code model's (`language: typescript`). A SQL model's inputs and columns are its SELECT's: take `timeoutSeconds` out.",
      "c (model): /body/sql: A model needs where its rows come from: one SELECT, as `sql: |` with the SQL on the lines below it, code, as `language: typescript` with its code beside the file, or a data source's table, as `extract: { source, table }`.",
    ]);
  });

  test("its output is read, typed and named as a SELECT's columns are", async () => {
    expect(
      await messages([
        feed({ output: undefined }),
        feed({ output: output({}) }, "b"),
        feed(
          {
            output: output({ id: { type: "string" }, Total: { type: "number" }, payload: {} }),
            mergeKey: ["order_no"],
            writeMode: "merge",
            tests: [{ type: "not_null", column: "totl" }],
          },
          "c",
        ),
      ]),
    ).toEqual([
      "shop/feed (model): /body/output: The model's `output` has not been read from its code. Export `output`, a z.object of one row, from the code: it is read when the code is saved, once a worker is available.",
      "b (model): /body/output: A code model's `output` is a z.object with a field for each column of its table, and it declares none.",
      "c (model): /body/output/properties/payload: `payload` declares no type a column can hold. Declare it as a number, a string, a boolean, z.iso.datetime(), z.iso.date(), z.uuid(), an object or an array.",
      "c (model): /body/output: `id` is a column every derived table has of its own. Give this field of its `output` another name.",
      'c (model): /body/output: "Total" cannot be a column\'s name: a name is small letters, digits and `_`, from a letter, at most 55. Rename the field in its `output`.',
      "c (model): /body/mergeKey/0: names `order_no`, which its output does not declare. It declares `id`, `Total`, `payload`.",
      "c (model): /body/tests/0/column: names `totl`, which its output does not declare. Did you mean `Total`? It declares `id`, `Total`, `payload`.",
    ]);
  });

  test("may keep history, and its output may not declare a column Volvel writes for each version", async () => {
    expect(
      await messages([
        feed({ writeMode: "history", mergeKey: ["order_no"], history: { track: ["amount"] } }),
        feed(
          {
            writeMode: "history",
            mergeKey: ["order_no"],
            output: output({ order_no: { type: "integer" }, valid_from: { type: "string" } }),
          },
          "b",
        ),
      ]),
    ).toEqual([
      "b (model): /body/output: `valid_from` is a column Volvel writes for each version of a history model's rows. Give this field of its `output` another name.",
    ]);
  });

  test("what it reads is a table of the workspace, never its own, and never round in a circle", async () => {
    expect(
      await messages([
        feed({ reads: ["custmers", "shop/feed"] }),
        feed({ reads: ["c"] }, "a"),
        model("c", "select order_no from a"),
      ]),
    ).toEqual([
      'shop/feed (model): /body/reads/0: There is no table "custmers" in this workspace, and no model builds one. Did you mean "customers"?',
      'shop/feed (model): /body/reads/1: A model may not read the table it builds, "shop/feed". Read the tables its rows come from.',
      'a (model): /body/reads/0: Models may not read each other in a circle: "a" reads "c", which reads "a". One of them has to read what the others read, not their tables.',
      'c (model): /body/sql line 1, column 22 of the SQL: Models may not read each other in a circle: "c" reads "a", which reads "c". One of them has to read what the others read, not their tables.',
    ]);
  });

  test("kept as files, each problem is said on the line of the field it is about", async () => {
    const content =
      "schemaVersion: 1\nbody:\n  language: typescript\n  sql: |\n    select 1 as x\n  reads:\n    - ordrs\n";
    const result = modelPlace("platform/shop/feed.model.yaml", content);
    if (!result || !("place" in result)) throw new Error(JSON.stringify(result));
    const yamlOnly = "schemaVersion: 1\nbody:\n  language: typescript\n  reads:\n    - ordrs\n";
    const placed = modelPlace("platform/shop/feed.model.yaml", yamlOnly);
    if (!placed || !("place" in placed)) throw new Error(JSON.stringify(placed));
    expect(placed.place).toEqual({
      file: "platform/shop/feed.model.yaml",
      line: 0,
      indent: 0,
      fields: { "": 2, language: 3, reads: 4 },
    });
    const body = { language: "typescript" as const, sql: "select 1 as x", reads: ["ordrs"] };
    const check = async (place: typeof placed.place, more: Said) =>
      (
        await checkModels(
          [{ path: "shop/feed", body: { ...body, ...more } as ModelInput["body"], place }],
          tables,
        )
      ).problems.map(modelProblemText);
    expect(await check(result.place, {})).toEqual([
      "platform/shop/feed.model.yaml:4: A code model's rows come from its code, so it has no `sql`. Take `sql` out, or take `language: typescript` out to make it a SQL model.",
    ]);
    expect(
      await check(placed.place, {
        sql: undefined,
        output: output({ x: { type: "string" } }),
      }),
    ).toEqual([
      'platform/shop/feed.model.yaml:4: There is no table "ordrs" in this workspace, and no model builds one. Did you mean "orders"?',
    ]);
  });
});

describe("a rule in SQL (#629)", () => {
  const rule = (sql: string, name = "the_rule") => ({ type: "sql" as const, name, sql });
  const ruled = (...tests: ReturnType<typeof rule>[]) =>
    model("sales/daily", "select region, sum(amount) as total from orders group by 1", { tests });

  test("one SELECT of `this` and the tables the model may read passes", async () => {
    expect(
      await messages([
        ruled(
          rule("select region from this where total < 0"),
          rule(
            "select t.region from this t join customers c on c.region = t.region where false",
            "other",
          ),
        ),
      ]),
    ).toEqual([]);
  });

  test("one that writes, calls what it may not, takes a parameter or reads no `this` is refused, in words", async () => {
    const said = async (sql: string) => (await messages([ruled(rule(sql))])).join("\n");
    expect(await said("delete from this")).toContain(
      "sales/daily (model): /body/tests/0/sql: Only SELECT is allowed. A test's SQL reads, and changes nothing.",
    );
    expect(await said("select set_config('a', 'b', false) from this")).toContain(
      "The function set_config() is not one a query may call.",
    );
    expect(await said("with gone as (delete from orders returning *) select * from this")).toMatch(
      /\/body\/tests\/0\/sql/,
    );
    expect(await said("select * from this where total > $1")).toContain(
      "A test is given nothing when it runs, so its SQL takes no parameters: it uses $1.",
    );
    expect(await said("select * from orders where amount < 0")).toContain(
      "A SQL test reads `this`, the rows the run is writing",
    );
  });

  test("one that names a table the workspace lacks, or the model's own by path, is refused on its place", async () => {
    expect(await messages([ruled(rule("select *\nfrom this join ordrs on true"))])).toEqual([
      'sales/daily (model): /body/tests/0/sql line 2, column 16 of the SQL: There is no table "ordrs" in this workspace, and no model builds one. Did you mean "orders"? A table is named by its path, in double quotes when it has a "/" or a "-".',
    ]);
    expect(
      (await messages([ruled(rule('select * from this, "sales/daily"'))])).join("\n"),
    ).toContain("A test reads the rows the run is writing as `this`, not by the model's path");
  });

  test("two with one name are refused", async () => {
    expect(
      await messages([
        ruled(rule("select * from this where false"), rule("select * from this where false")),
      ]),
    ).toEqual([
      "sales/daily (model): /body/tests/1/name: Two tests are called `the_rule`. Give each SQL test a name of its own.",
    ]);
  });

  test("a problem in its SQL is said on the file's line, and the console writes it as a block", async () => {
    const content =
      "schemaVersion: 1\nbody:\n  sql: |\n    select region from orders\n  tests:\n    - type: not_null\n      column: region\n    - type: sql\n      name: the_rule\n      sql: |\n        select *\n          from this join ordrs on true\n";
    const result = modelPlace("platform/sales/daily.model.yaml", content);
    if (!result || !("place" in result)) throw new Error(JSON.stringify(result));
    expect(result.place.tests).toEqual({ 1: { line: 11, indent: 8 } });
    const { manifests } = parseResourceFiles([{ path: "sales/daily.model.yaml", content }]);
    const { models, scope } = modelsOf(manifests, {
      places: new Map([["sales/daily", result.place]]),
      tables: ["orders"],
    });
    expect((await checkModels(models, scope)).problems.map(modelProblemText)).toEqual([
      'platform/sales/daily.model.yaml:12:26: There is no table "ordrs" in this workspace, and no model builds one. Did you mean "orders"? A table is named by its path, in double quotes when it has a "/" or a "-".',
    ]);

    const [written] = renderResourceFiles(
      [
        {
          kind: "model",
          schemaVersion: 1,
          path: "m",
          ownership: "ui",
          body: { sql: "select 1 as x", tests: [rule("select * from this where x < 0")] },
        },
      ],
      [modelKind],
    );
    expect(written?.content).toMatch(/ {6}sql: \|-?\n {8}select \* from this where x < 0/);
    const back = parseResourceFiles([written as { path: string; content: string }]);
    expect(back.manifests[0]?.body.tests).toEqual([rule("select * from this where x < 0")]);
  });
});

describe("a model whose body does not have the shape of its kind", () => {
  const whole: Record<string, ModelInput["body"]> = {
    sql: { sql: "select region from orders" },
    merge: {
      sql: "select region from orders",
      writeMode: "merge",
      mergeKey: ["region"],
      incremental: { by: "region" },
    },
    history: {
      sql: "select region from orders",
      writeMode: "history",
      mergeKey: ["region"],
      history: { gone: "close" },
    },
    code: {
      language: "typescript",
      output: { type: "object", properties: { region: { type: "string" } } },
      reads: ["orders"],
    },
    extract: { extract: { source: "warehouse", table: "visit" } },
  };
  const values = [
    null,
    5,
    true,
    "x",
    [],
    {},
    [null],
    [5],
    [{}],
    [["x"]],
    { a: null },
    { a: 5 },
    [{ type: "unique" }],
    [{ type: "sql" }],
    [{ type: "sql", sql: 5 }],
    [{ not_null: ["region"] }],
    { type: "rules" },
    { type: "rules", rules: [null] },
    { at: 5, track: 5 },
  ];
  const fields = Object.keys((modelKind.body as { properties: object }).properties);

  test.each(Object.keys(whole))("breaks no check, whichever field is wrong: %s", async (name) => {
    for (const field of fields) {
      for (const value of values) {
        const body = { ...whole[name], [field]: value } as ModelInput["body"];
        for (const more of [{}, { unread: true, anyTable: true }]) {
          await expect(
            checkModels([{ path: "a", body }], { ...tables, ...more }),
            `${field}: ${JSON.stringify(value)}`,
          ).resolves.toBeDefined();
        }
      }
    }
    for (const value of values) {
      const body = value as unknown as ModelInput["body"];
      await expect(checkModels([{ path: "a", body }], tables)).resolves.toBeDefined();
    }
  });

  test("still says what it reads, and is a table that the other models may read", async () => {
    const broken = { sql: "select region from orders", tests: 5 } as unknown as ModelInput["body"];
    const { problems, graph } = await checkModels(
      [{ path: "broken", body: broken }, model("reader", "select region from broken")],
      tables,
    );
    expect(problems).toEqual([]);
    expect(graph.edges).toEqual([{ from: "broken", to: "reader" }]);
    expect(graph.models.find((one) => one.path === "broken")?.inputs).toMatchObject([
      { name: "orders", kind: "table" },
    ]);
  });
});
