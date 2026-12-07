import { describe, expect, test } from "vitest";
import {
  platformRename,
  replaceTableAt,
  settingOf,
  starterCodeModel,
  starterExtract,
  starterModel,
  suggestedNames,
  tidyModel,
} from "./model.ts";
import { fileMarkers, modelFile } from "./modelSource.ts";

describe("a model's body as it is saved", () => {
  test("leaves out what says nothing, and a key without a merge", () => {
    expect(
      tidyModel({
        sql: "select 1 as one",
        description: "  ",
        writeMode: "replace",
        mergeKey: ["one"],
        columns: { one: { description: "" } },
        rules: { type: "open" },
        triggers: [],
        tests: [],
        indexes: [],
      }),
    ).toEqual({ sql: "select 1 as one" });
    expect(tidyModel({ sql: "s", writeMode: "merge", mergeKey: ["day"] })).toEqual({
      sql: "s",
      writeMode: "merge",
      mergeKey: ["day"],
    });
  });

  test("keeps a history's key and its settings, less the default (#523)", () => {
    expect(
      tidyModel({
        sql: "s",
        writeMode: "history",
        mergeKey: ["code"],
        history: { at: "changed", track: ["region"], gone: "close" },
      }),
    ).toEqual({
      sql: "s",
      writeMode: "history",
      mergeKey: ["code"],
      history: { at: "changed", track: ["region"] },
    });
    expect(tidyModel({ sql: "s", writeMode: "replace", history: { gone: "keep" } })).toEqual({
      sql: "s",
    });
  });

  test("keeps a partition and what it keeps while the model is incremental (#525)", () => {
    const incremental = { by: "day" };
    expect(tidyModel({ sql: "s", incremental, partition: "month", keep: " 24 months " })).toEqual({
      sql: "s",
      incremental,
      partition: "month",
      keep: "24 months",
    });
    expect(tidyModel({ sql: "s", partition: "month", keep: "24 months" })).toEqual({ sql: "s" });
    expect(tidyModel({ sql: "s", incremental, keep: "24 months" })).toEqual({
      sql: "s",
      incremental,
    });
  });

  test("only a SQL model keeps a partition: an extract's and a code model's are not saved (decision 0021)", () => {
    const incremental = { by: "changed_at" };
    const extract = { source: "old-records", table: "visit" };
    expect(
      tidyModel({
        sql: "",
        extract,
        writeMode: "merge",
        mergeKey: ["id"],
        incremental,
        partition: "month",
        keep: "24 months",
      }),
    ).toEqual({ extract, writeMode: "merge", mergeKey: ["id"], incremental });
    const code = tidyModel({
      sql: "",
      language: "typescript",
      source: { language: "typescript", code: "export default model({})" },
      incremental,
      partition: "day",
      keep: "90 days",
    });
    expect(code.partition).toBeUndefined();
    expect(code.keep).toBeUndefined();
  });

  test("a new model names its columns, and a merge has its key", () => {
    const reads = {
      name: "sales/orders",
      columns: [{ name: "id" }, { name: "created_at" }, { name: "total" }, { name: "day" }],
    };
    expect(starterModel({ writeMode: "replace", reads })).toEqual({
      sql: 'select\n  total,\n  day\nfrom "sales/orders"\n',
    });
    expect(starterModel({ writeMode: "merge", reads, key: "day" }).mergeKey).toEqual(["day"]);
    expect(starterModel({ writeMode: "merge", reads }).mergeKey).toEqual(["total"]);
    const alone = starterModel({ writeMode: "merge" });
    expect(alone.sql).toContain("as day");
    expect(alone.mergeKey).toEqual(["day"]);
  });
});

describe("a table that is not there", () => {
  test("the names the check suggests are read from its words", () => {
    expect(
      suggestedNames({
        message:
          'There is no table "sales/order" in this workspace, and no model builds one. Did you mean "sales/orders" and "sales/orderz"? A table is named by its path.',
      }),
    ).toEqual(["sales/orders", "sales/orderz"]);
    expect(suggestedNames({ message: "Something else." })).toEqual([]);
  });

  test("a suggestion takes the place of the name, quoted or not", () => {
    const sql = 'select a\nfrom "sales/order" o\njoin custmers c on true';
    expect(replaceTableAt(sql, { line: 2, column: 6 }, "sales/orders")).toBe(
      'select a\nfrom "sales/orders" o\njoin custmers c on true',
    );
    expect(replaceTableAt(sql, { line: 3, column: 6 }, "customers")).toBe(
      'select a\nfrom "sales/order" o\njoin customers c on true',
    );
  });

  test("a problem's setting is the top of its field", () => {
    expect(settingOf({ path: "", message: "", field: "/body/tests/2/column" })).toBe("tests");
    expect(settingOf({ path: "", message: "", field: "/body/mergeKey" })).toBe("mergeKey");
  });
});

describe("the Source view", () => {
  test("the file has the SQL as a block, and a problem in it is on the file's line", () => {
    const body = {
      sql: "select\n  total\nfrom nothere\n",
      writeMode: "merge" as const,
      mergeKey: ["total"],
    };
    const file = modelFile("sales/daily", body);
    expect(file.name).toBe("sales/daily.model.yaml");
    expect(file.text).toContain("sql: |");
    const lines = file.text.split("\n");
    const markers = fileMarkers(file.name, file.text, [
      { path: "", message: "no table", field: "/body/sql", line: 3, column: 6 },
      { path: "", message: "bad key", field: "/body/mergeKey" },
    ]);
    const sql = markers[0];
    expect(lines[(sql?.line ?? 0) - 1]?.slice((sql?.column ?? 1) - 1)).toBe("nothere");
    expect(lines[(markers[1]?.line ?? 0) - 1]).toContain("mergeKey");
  });
});

describe("a code model's body (#526)", () => {
  test("has no SQL, keeps what only a code model has, and no retries when it tries once", () => {
    expect(
      tidyModel({
        sql: "",
        language: "typescript",
        source: { language: "typescript", code: "export default async function* () {}" },
        reads: ["orders"],
        uses: { connections: [], secrets: ["KEY"] },
        worker: "clinic",
        timeoutSeconds: 120,
        retries: { limit: 0, delaySeconds: 30, backoff: true },
      }),
    ).toEqual({
      language: "typescript",
      source: { language: "typescript", code: "export default async function* () {}" },
      reads: ["orders"],
      uses: { secrets: ["KEY"] },
      worker: "clinic",
      timeoutSeconds: 120,
    });
  });

  test("starts from code that exports its output and yields its rows, reading the table it names", () => {
    const body = starterCodeModel({ writeMode: "merge", reads: "orders" });
    expect(body).toMatchObject({
      language: "typescript",
      reads: ["orders"],
      writeMode: "merge",
      mergeKey: ["day"],
    });
    expect(body.source?.code).toContain("export const output = z.object({");
    expect(body.source?.code).toContain("export default async function* (ctx: ScriptContext)");
    expect(body.source?.code).toContain('ctx.table("orders")');
    expect("sql" in body).toBe(false);
  });
});

describe("an extract's body (#527)", () => {
  test("has no SQL, and leaves out an empty list, a rename to itself and a zone of UTC", () => {
    expect(
      tidyModel({
        sql: "",
        extract: {
          source: "old-records",
          table: "visit",
          columns: [],
          rename: { fee_amt: "fee", visit_no: "visit_no", seen_at: " " },
          zones: { seen_at: "UTC", logged_at: "Europe/Madrid" },
        },
      }),
    ).toEqual({
      extract: {
        source: "old-records",
        table: "visit",
        rename: { fee_amt: "fee" },
        zones: { logged_at: "Europe/Madrid" },
      },
    });
  });

  test("starts from its table copied whole, a column named as a table's own given another name", () => {
    expect(
      starterExtract({
        source: "old-records",
        table: "visit",
        writeMode: "merge",
        key: "id",
        columns: ["id", "pet", "updated_at"],
      }),
    ).toEqual({
      extract: {
        source: "old-records",
        table: "visit",
        rename: { id: "visit_id", updated_at: "changed_at" },
      },
      writeMode: "merge",
      mergeKey: ["visit_id"],
    });
    expect(starterExtract({ source: "s", table: "t", writeMode: "replace", key: "id" })).toEqual({
      extract: { source: "s", table: "t" },
    });
    expect(platformRename("id", "Old Visits")).toBe("old_visits_id");
    expect(platformRename("created_at", "x")).toBe("made_at");
  });
});
