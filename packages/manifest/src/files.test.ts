import { describe, expect, test } from "vitest";
import type { BundleManifest } from "./bundle.js";
import { checkBundleManifests } from "./bundle-check.js";
import { renderSchemas } from "./emit.js";
import { isRepositoryPath, isSourceFile } from "./envelope.js";
import {
  asFolderFile,
  docsRoots,
  entryFor,
  fileAt,
  fileOf,
  folderPathProblem,
  howToRead,
  ignoredFolder,
  isResourceFile,
  modelPlace,
  movedFile,
  ontoWritten,
  pagesOnlyFolders,
  parseRepositoryConfig,
  parseRepositoryFiles,
  parseResourceFiles,
  renderRepositoryFiles,
  renderResourceFiles,
  resourceFileName,
  resourceOfFile,
  sameResourceFile,
  saysNothingBeside,
} from "./files.js";
import { platformKinds } from "./kinds.js";
import { validateJson } from "./registry.js";

const script: BundleManifest = {
  kind: "script",
  schemaVersion: 1,
  path: "orders/sync",
  ownership: "ui",
  body: {
    // Written out of order on purpose: the file follows the schema's order.
    uses: { connections: ["shop"], secrets: [], variables: [] },
    retries: { backoff: true, limit: 2, delaySeconds: 30 },
    timeoutSeconds: 60,
    output: { type: "object" },
    input: { type: "object", properties: { since: { type: "string" } } },
    description: "Copies new orders.",
    entry: entryFor("script", "orders/sync"),
    source: {
      language: "typescript",
      code: "export default async function (input: { since: string }) {\n  return { sent: 0 };\n}\n",
    },
  },
};
const flow: BundleManifest = {
  kind: "flow",
  schemaVersion: 1,
  path: "orders/handle",
  ownership: "ui",
  body: {
    description: "Checks an order.",
    nodes: {
      start: { type: "trigger", trigger: { type: "manual" } },
      check: { type: "script", script: "orders/sync", input: "{'order': trigger}" },
      route: {
        type: "branch",
        cases: [{ name: "large", when: "trigger.total > 1000.0 &&\n  trigger.currency == 'USD'" }],
      },
    },
    edges: [
      { from: "start", to: "check" },
      { from: "check", to: "route" },
    ],
  },
};
const variable: BundleManifest = {
  kind: "variable",
  schemaVersion: 1,
  path: "orders/batch-size",
  ownership: "ui",
  body: { description: "no", default: "1e3" },
};

describe("resources as files", () => {
  test("each resource is one YAML file named by its path and kind, with source beside it", () => {
    const files = renderResourceFiles([script, flow, variable], platformKinds);
    expect(files.map((file) => file.path)).toEqual([
      "orders/batch-size.variable.yaml",
      "orders/handle.flow.yaml",
      "orders/sync.script.ts",
      "orders/sync.script.yaml",
    ]);
    const yaml = files.find((file) => file.path === "orders/sync.script.yaml")?.content ?? "";
    // Neither the entry nor the source is in the YAML: one is derived, the other is the .ts file.
    expect(yaml).not.toContain("entry");
    expect(yaml).not.toContain("export default");
    // Keys follow the schema, whatever order the manifest held them in.
    expect([...yaml.matchAll(/^ {2}([a-zA-Z]+):/gm)].map((match) => match[1])).toEqual([
      "description",
      "input",
      "output",
      "timeoutSeconds",
      "retries",
      "uses",
    ]);
    expect(yaml).toContain("retries:\n    limit: 2\n    delaySeconds: 30\n    backoff: true\n");
    expect(files.find((file) => file.path.endsWith(".ts"))?.content).toBe(
      (script.body.source as { code: string }).code,
    );
  });

  test("a flow's direction is written after its description and before its nodes, and read back", () => {
    const drawn = { ...flow, body: { ...flow.body, direction: "vertical" } } as BundleManifest;
    const files = renderResourceFiles([drawn], platformKinds);
    const text = files[0]?.content ?? "";
    expect(text.indexOf("description:")).toBeLessThan(text.indexOf("direction: vertical"));
    expect(text.indexOf("direction:")).toBeLessThan(text.indexOf("nodes:"));
    expect(parseResourceFiles(files).manifests[0]?.body).toMatchObject({ direction: "vertical" });
  });

  test("a flow keeps its nodes in the order their author gave them, and strings that look like something else stay strings", () => {
    const files = renderResourceFiles([flow, variable], platformKinds);
    const text = files.find((file) => file.path.endsWith(".flow.yaml"))?.content ?? "";
    expect(text.indexOf("start:")).toBeLessThan(text.indexOf("check:"));
    expect(text.indexOf("check:")).toBeLessThan(text.indexOf("route:"));
    const back = parseResourceFiles(files);
    expect(back.problems).toEqual([]);
    expect(back.manifests.find((manifest) => manifest.kind === "variable")?.body).toEqual({
      description: "no",
      default: "1e3",
    });
  });

  test("reading the files gives the manifests back, and writing them again gives the same bytes", () => {
    const files = renderResourceFiles([script, flow, variable], platformKinds);
    const back = parseResourceFiles(files);
    expect(back.problems).toEqual([]);
    expect(back.manifests.every((manifest) => manifest.ownership === "ui")).toBe(true);
    const sync = back.manifests.find((manifest) => manifest.path === "orders/sync");
    expect(sync?.body).toEqual(script.body);
    expect(sync?.body.entry).toBe("ui_script_orders_ssync");
    expect(back.manifests.find((manifest) => manifest.path === "orders/handle")?.body).toEqual(
      flow.body,
    );
    expect(renderResourceFiles(back.manifests, platformKinds)).toEqual(files);
  });

  test("generated bodies of awkward strings survive the trip", () => {
    const awkward = ["no", "yes", "null", "~", "1e3", "0x1F", "2026-11-13", "", " lead", "a: b"];
    awkward.push("# not a comment", "- dash", "multi\nline\n", "'q'", '"dq"', "{a}", "*x", "é中");
    let seed = 11;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const pick = () => awkward[Math.floor(random() * awkward.length)] as string;
    const value = (depth: number): unknown => {
      const roll = random();
      if (depth > 3 || roll < 0.35) return pick();
      if (roll < 0.45) return Math.floor(random() * 1000) - 500;
      if (roll < 0.5) return random() < 0.5;
      if (roll < 0.55) return null;
      if (roll < 0.75)
        return Array.from({ length: Math.floor(random() * 4) }, () => value(depth + 1));
      return Object.fromEntries(
        Array.from({ length: Math.floor(random() * 4) }, (_, index) => [
          `k${index}`,
          value(depth + 1),
        ]),
      );
    };
    for (let round = 0; round < 300; round++) {
      const manifest: BundleManifest = {
        kind: "variable",
        schemaVersion: 1,
        path: `gen/v${round}`,
        ownership: "ui",
        body: { description: pick(), extra: value(0) },
      };
      const files = renderResourceFiles([manifest], platformKinds);
      const back = parseResourceFiles(files);
      expect(back.problems).toEqual([]);
      expect(back.manifests[0]?.body).toEqual(manifest.body);
      expect(renderResourceFiles(back.manifests, platformKinds)).toEqual(files);
    }
  });

  test("no two paths share an entry", () => {
    const paths = ["a/b", "a_b", "a-b", "a/b_c", "a_b/c", "a-b-c", "a_sb", "a_ub"];
    expect(new Set(paths.map((path) => entryFor("script", path))).size).toBe(paths.length);
    expect(entryFor("script", "orders/send-to_erp")).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  test("what is wrong with the files is said, naming each file", () => {
    const { manifests, problems } = parseResourceFiles([
      { path: "README.md", content: "" },
      { path: "Orders/Sync.script.yaml", content: "schemaVersion: 1\nbody: {}\n" },
      { path: "bad.variable.yaml", content: "schemaVersion: 1\nbody: [unclosed\n" },
      { path: "nobody.variable.yaml", content: "schemaVersion: 1\n" },
      { path: "extra.variable.yaml", content: "schemaVersion: 1\nbody: {}\nowner: me\n" },
      { path: "lonely.script.ts", content: "export default async () => 1;\n" },
      { path: "bare.script.yaml", content: "schemaVersion: 1\nbody: {}\n" },
      { path: "note.variable.ts", content: "x" },
      { path: "note.variable.yaml", content: "schemaVersion: 1\nbody: {}\n" },
      { path: "twice.variable.yaml", content: "schemaVersion: 1\nbody: {}\n" },
      { path: "twice.event.yaml", content: "schemaVersion: 1\nbody: {}\n" },
      { path: "ok/fine.variable.yaml", content: "schemaVersion: 1\nbody:\n  default: a\n" },
    ]);
    expect(problems).toEqual([
      'Orders/Sync.script.yaml: "Orders/Sync" is not a resource path. Use lowercase letters, digits, hyphens and underscores, in folders.',
      "README.md: is not named <path>.<kind>.yaml or <path>.<kind>.ts.",
      expect.stringMatching(/^bad\.variable\.yaml: is not valid YAML\./),
      "bare.script.yaml: needs its source beside it, as bare.script.ts.",
      "extra.variable.yaml: has keys other than key, path, title, schemaVersion and body: owner.",
      "nobody.variable.yaml: needs a body.",
      "twice.variable.yaml: the path twice is already used by twice.event.yaml.",
      "lonely.script.ts: has no lonely.script.yaml beside it.",
      "note.variable.ts: a variable has no source.",
    ]);
    expect(manifests.map((manifest) => manifest.path)).toEqual(["note", "ok/fine", "twice"]);
  });
});

describe("a code model as files (decision 0017)", () => {
  const output = {
    type: "object",
    properties: { order_no: { type: "integer" }, amount: { type: "number" } },
    "x-order": ["order_no", "amount"],
  };
  const code = "export const output = z.object({});\nexport default async function* () {}\n";

  test("is kept as <path>.model.yaml beside <path>.model.ts, as a console script is", () => {
    const files = renderResourceFiles(
      [
        {
          kind: "model",
          schemaVersion: 1,
          path: "shop/orders-feed",
          ownership: "ui",
          body: {
            language: "typescript",
            entry: entryFor("model", "shop/orders-feed"),
            output,
            schemaSource: "code",
            reads: ["shop/customers"],
            source: { language: "typescript", code },
          },
        },
      ],
      platformKinds,
    );
    expect(files.map((file) => file.path)).toEqual([
      "shop/orders-feed.model.ts",
      "shop/orders-feed.model.yaml",
    ]);
    expect(files[0]?.content).toBe(code);
    expect(files[1]?.content).not.toMatch(/entry|source:|sql/);
    expect(files[1]?.content).toMatch(/language: typescript/);

    const { manifests, problems } = parseResourceFiles(files);
    expect(problems).toEqual([]);
    expect(manifests[0]?.body).toMatchObject({
      language: "typescript",
      entry: entryFor("model", "shop/orders-feed"),
      reads: ["shop/customers"],
      source: { language: "typescript", code },
    });
  });

  test("a code model needs its code beside it, and a SQL model has none", () => {
    expect(isResourceFile("platform/shop/feed.model.ts", new Set(["model"]))).toBe(true);
    const { problems } = parseResourceFiles([
      { path: "feed.model.yaml", content: "schemaVersion: 1\nbody:\n  language: typescript\n" },
      {
        path: "daily.model.yaml",
        content: "schemaVersion: 1\nbody:\n  sql: |\n    select 1 as x\n",
      },
      { path: "daily.model.ts", content: code },
    ]);
    expect(problems).toEqual([
      "feed.model.yaml: needs its source beside it, as feed.model.ts.",
      "daily.model.ts: is code beside a SQL model. A code model says `language: typescript` in daily.model.yaml, and has no `sql`.",
    ]);
  });
});

describe("what a file says beside its body", () => {
  const kinds = new Set(platformKinds.map((kind) => kind.kind));
  const variable = (extra = "") => `${extra}schemaVersion: 1\nbody:\n  default: "5"\n`;

  test("a key and a title are read, written back only when they say something, and the bytes of a file without them do not move", () => {
    const plain = parseResourceFiles([{ path: "limits/size.variable.yaml", content: variable() }]);
    expect(plain.manifests[0]).toEqual({
      kind: "variable",
      schemaVersion: 1,
      path: "limits/size",
      ownership: "ui",
      body: { default: "5" },
    });
    expect(renderResourceFiles(plain.manifests, platformKinds)[0]?.content).toBe(variable());

    const moved = parseResourceFiles([
      {
        path: "lending/limits/size.variable.yaml",
        content: variable("key: limits/size\ntitle: Batch size\n"),
      },
    ]);
    expect(moved.problems).toEqual([]);
    expect(moved.manifests[0]).toMatchObject({
      path: "lending/limits/size",
      key: "limits/size",
      title: "Batch size",
    });
    expect(renderResourceFiles(moved.manifests, platformKinds)).toEqual([
      {
        path: "lending/limits/size.variable.yaml",
        content: variable("key: limits/size\ntitle: Batch size\n"),
      },
    ]);
    // A key that is the path says nothing, and is not written.
    const same = parseResourceFiles([
      { path: "limits/size.variable.yaml", content: variable("key: limits/size\n") },
    ]);
    expect(renderResourceFiles(same.manifests, platformKinds)[0]?.content).toBe(variable());
  });

  test("a script's code is named by its key, so moving it leaves the code's name as it was", () => {
    const yaml =
      "input: {}\noutput: {}\ntimeoutSeconds: 30\nretries: { limit: 0, delaySeconds: 0, backoff: false }\nuses: { connections: [], secrets: [], variables: [] }\n"
        .split("\n")
        .filter(Boolean)
        .map((line) => `  ${line}`)
        .join("\n");
    const files = (path: string, head = "") => [
      { path: `${path}.script.yaml`, content: `${head}schemaVersion: 1\nbody:\n${yaml}\n` },
      { path: `${path}.script.ts`, content: "export default async () => ({});\n" },
    ];
    const before = parseResourceFiles(files("requests/submit")).manifests[0];
    const after = parseResourceFiles(files("lending/file", "key: requests/submit\n")).manifests[0];
    expect(after?.body.entry).toBe(before?.body.entry);
    expect(after?.path).toBe("lending/file");
  });

  test("a key or a path that is not written as one, and a key used twice, are said by file", () => {
    expect(
      parseResourceFiles([
        { path: "a.variable.yaml", content: variable("key: Not A Key\n") },
        { path: "b.variable.yaml", content: variable("key: shared\n") },
        { path: "c.variable.yaml", content: variable("key: shared\n") },
        { path: "d.variable.yaml", content: variable("title: 4\n") },
      ]).problems,
    ).toEqual([
      "a.variable.yaml: its key is written as a path is: lowercase letters, digits, hyphens and underscores, in folders.",
      "c.variable.yaml: the key shared is already the key of b.variable.yaml. A key belongs to one resource.",
      "d.variable.yaml: its title must be text.",
    ]);
  });

  test("files are found anywhere in a repository, each getting its path from the root it is under", () => {
    const parsed = parseRepositoryFiles(
      [
        { path: "platform/limits/size.variable.yaml", content: variable() },
        { path: "src/lending/limits/count.variable.yaml", content: variable() },
        { path: "src/Features/Desk/open.variable.yaml", content: variable("path: desk/open\n") },
        {
          path: "docs/notes/elsewhere.variable.yaml",
          content: variable("path: notes/elsewhere\n"),
        },
        { path: "docs/lost.variable.yaml", content: variable() },
        // Nobody's: not a kind, a test, a config, and code beside no resource.
        { path: "src/orders.test.ts", content: "" },
        { path: "vite.config.ts", content: "" },
        { path: "src/helpers.script.ts", content: "export const x = 1;" },
        {
          path: "src/lending/tech-desk.group.yaml",
          content: "title: Tech Desk\nschemaVersion: 1\n",
        },
      ],
      { folder: "platform", roots: ["src"], kinds },
    );
    expect(parsed.problems).toEqual([
      "docs/lost.variable.yaml: is outside every folder that gives a resource its path (platform, src). Say its path in the file, as path: <path>, or keep it under one of them.",
    ]);
    expect(parsed.manifests.map((one) => [one.path, one.source?.file ?? null])).toEqual([
      ["notes/elsewhere", "docs/notes/elsewhere.variable.yaml"],
      // Where the console would have written it: it need not say where it is.
      ["limits/size", null],
      ["desk/open", "src/Features/Desk/open.variable.yaml"],
      ["lending/limits/count", "src/lending/limits/count.variable.yaml"],
    ]);
    expect(parsed.files.get("lending/limits/count")).toBe("src/lending/limits/count.variable.yaml");
  });

  test("a repository says its roots and what to leave unread in volvel.yaml", () => {
    expect(parseRepositoryConfig(undefined)).toEqual({
      config: { roots: [], ignore: [], docs: [] },
      problems: [],
    });
    const read = parseRepositoryConfig("roots: [src/, ./features]\nignore:\n  - vendor\n");
    expect(read).toEqual({
      config: { roots: ["src", "features"], ignore: ["vendor"], docs: [] },
      problems: [],
    });
    expect(ignoredFolder("vendor/lib", read.config)).toBe(true);
    expect(ignoredFolder("src/node_modules", read.config)).toBe(true);
    expect(ignoredFolder(".platform", read.config)).toBe(true);
    expect(ignoredFolder("src/lending", read.config)).toBe(false);
    expect(parseRepositoryConfig("roots: src\nfolders: [a]\n").problems).toEqual([
      "volvel.yaml: has keys other than roots, ignore, docs, entry and resources: folders.",
      "volvel.yaml: roots is a list of folders.",
    ]);
  });
});

describe("a page of documentation as a file", () => {
  const kinds = new Set(platformKinds.map((kind) => kind.kind));
  const page =
    "---\ntitle: Refund an order\ntopic: support-refunds\n---\n\nAsk for the RMA first.\n";
  const table = "schemaVersion: 1\nbody:\n  columns:\n    number:\n      type: text\n";

  test("is a Markdown file under the folder of pages, read as it is, with its path from where it is", () => {
    const read = parseRepositoryFiles(
      [
        { path: "platform/docs/handbook/support/refunds.md", content: page },
        { path: "platform/docs/handbook/index.md", content: "---\ntitle: Handbook\n---\n" },
        { path: "platform/orders.table.yaml", content: table },
        // Markdown anywhere else is nobody's page.
        { path: "README.md", content: "# Read me\n" },
        { path: "platform/README.md", content: "# Read me\n" },
      ],
      { folder: "platform", roots: [], kinds },
    );
    expect(read.problems).toEqual([]);
    expect(read.manifests.map((one) => [one.kind, one.path, one.title])).toEqual([
      ["table", "orders", undefined],
      ["doc", "handbook/index", "Handbook"],
      ["doc", "handbook/support/refunds", "Refund an order"],
    ]);
    const refunds = read.manifests[2];
    expect(refunds?.body).toEqual({ source: page });
    expect(refunds?.ownership).toBe("ui");
    // Where the console would have written it: nothing more needs saying.
    expect(refunds?.source).toBeUndefined();
    expect(read.files.get("handbook/support/refunds")).toBe(
      "platform/docs/handbook/support/refunds.md",
    );
  });

  test("is written back as the same bytes, where it was found", () => {
    const options = { folder: "platform", roots: [], kinds, docs: ["handbook", "platform/docs"] };
    const files = [
      { path: "handbook/support/refunds.md", content: page },
      {
        path: "platform/docs/made-in-console.md",
        content: "---\ntitle: Made here\n---\n\nWords.\n",
      },
    ];
    const read = parseRepositoryFiles(files, options);
    expect(read.problems).toEqual([]);
    // A page kept in a folder of the repository's own is the repository's to change.
    expect(read.manifests.map((one) => [one.path, one.source?.file])).toEqual([
      ["support/refunds", "handbook/support/refunds.md"],
      ["made-in-console", undefined],
    ]);
    expect(renderRepositoryFiles(read.manifests, platformKinds, options)).toEqual(files);
    expect(isResourceFile("handbook/support/refunds.md", kinds, options.docs)).toBe(true);
    expect(isResourceFile("handbook/support/chart.png", kinds, options.docs)).toBe(false);
    expect(isResourceFile("notes/refunds.md", kinds, options.docs)).toBe(false);
    expect(isResourceFile("handbook/support/refunds.md", kinds)).toBe(false);
  });

  test("a file given twice is one file, as a push gives the branch's files and the workspace's together", () => {
    const file = { path: "platform/docs/handbook/index.md", content: page };
    const read = parseRepositoryFiles([file, { ...file }], {
      folder: "platform",
      roots: [],
      kinds,
    });
    expect(read.problems).toEqual([]);
    expect(read.manifests).toHaveLength(1);
  });

  test("a repository names its folders of pages, and the console's is used when it names none", () => {
    const { config } = parseRepositoryConfig("docs: [handbook/, ./guides]\n");
    expect(config.docs).toEqual(["handbook", "guides"]);
    expect(docsRoots(config, "platform")).toEqual(["handbook", "guides"]);
    expect(docsRoots(parseRepositoryConfig(undefined).config, "console")).toEqual(["console/docs"]);
  });

  test("a file whose name is not a path is refused, and never renamed to fit", () => {
    const read = parseRepositoryFiles([{ path: "platform/docs/Refund Policy.md", content: page }], {
      folder: "platform",
      roots: [],
      kinds,
    });
    expect(read.manifests).toEqual([]);
    expect(read.problems).toEqual([
      "platform/docs/Refund Policy.md: a page's name and its folders are written in lowercase letters, digits, hyphens and underscores. Rename the file: nothing renames it for you.",
    ]);
  });

  test("a page and another resource cannot have the one path, and a page keeps its identity by its key", () => {
    const clash = parseRepositoryFiles(
      [
        { path: "platform/docs/orders.md", content: page },
        { path: "platform/orders.table.yaml", content: table },
      ],
      { folder: "platform", roots: [], kinds },
    );
    expect(clash.problems).toEqual([
      "platform/docs/orders.md: the path orders is already used by platform/orders.table.yaml.",
    ]);
    const moved = parseRepositoryFiles(
      [
        {
          path: "platform/docs/support/refunding.md",
          content: "---\ntitle: Refunding\nkey: support/refunds\n---\n",
        },
      ],
      { folder: "platform", roots: [], kinds },
    );
    expect(moved.manifests[0]).toMatchObject({ path: "support/refunding", key: "support/refunds" });
  });

  test("moves with its page when the page is renamed, and is the same file whatever its line endings", () => {
    expect(
      movedFile("handbook/support/refunds.md", "doc", "support/refunds", "support/returns"),
    ).toBe("handbook/support/returns.md");
    expect(sameResourceFile("a.md", "one\r\ntwo\r\n", "one\ntwo\n")).toBe(true);
    expect(sameResourceFile("a.md", "one\n", "two\n")).toBe(false);
  });

  test("among the console's own files it is under docs/, and has no YAML schema", () => {
    const manifest = parseRepositoryFiles(
      [{ path: "platform/docs/support/refunds.md", content: page }],
      { folder: "platform", roots: [], kinds },
    ).manifests;
    const files = renderResourceFiles(manifest, platformKinds);
    expect(files).toEqual([{ path: "docs/support/refunds.md", content: page }]);
    expect(parseResourceFiles(files).manifests).toEqual(manifest);
    expect(Object.keys(renderSchemas())).not.toContain("files/doc.v1.schema.json");
    expect(Object.keys(renderSchemas())).toContain("kinds/doc.v1.schema.json");
  });
});

describe("the published schema of a file", () => {
  const schema = (name: string) =>
    JSON.parse(renderSchemas()[`files/${name}.v1.schema.json`] ?? "{}");

  test("accepts what the reader accepts, and names a key it does not know", () => {
    const variable = schema("variable");
    expect(
      validateJson(
        variable,
        {
          key: "limits/size",
          path: "lending/limits/size",
          title: "Batch size",
          schemaVersion: 1,
          body: { default: "5" },
        },
        "",
        true,
      ),
    ).toEqual([]);
    expect(validateJson(variable, { schemaVersion: 1, body: {}, owner: "me" }, "", true)).toEqual([
      expect.objectContaining({ message: expect.stringContaining("owner") }),
    ]);
    // A script's code is in the file beside it, so its file says neither entry nor source.
    expect(Object.keys(schema("script").properties.body.properties)).not.toContain("source");
    expect(schema("script").properties.body.required).not.toContain("entry");
    // One of a tenant's access has a key and no path, and may be nothing but a title.
    expect(validateJson(schema("group"), { title: "Tech Desk", schemaVersion: 1 })).toEqual([]);
    expect(Object.keys(schema("group").properties)).not.toContain("path");
  });
});

describe("files written back where a repository keeps them", () => {
  const kinds = new Set(platformKinds.map((kind) => kind.kind));
  const options = { folder: "platform", roots: ["src"] };
  const files = [
    {
      path: "platform/limits/size.variable.yaml",
      content: 'schemaVersion: 1\nbody:\n  default: "1"\n',
    },
    {
      path: "src/lending/limit.variable.yaml",
      content: 'schemaVersion: 1\nbody:\n  default: "5"\n',
    },
    {
      path: "tools/keep.variable.yaml",
      content: 'path: lending/retention\nschemaVersion: 1\nbody:\n  default: "30"\n',
    },
    {
      path: "src/requests/submit.script.yaml",
      content: "key: old/submit\nschemaVersion: 1\nbody:\n  timeoutSeconds: 30\n",
    },
    { path: "src/requests/submit.script.ts", content: "export default async () => 1;\n" },
  ];

  test("each file comes back at its own place with its own bytes, and says its path only when its place does not", () => {
    const parsed = parseRepositoryFiles(files, { ...options, kinds });
    expect(parsed.problems).toEqual([]);
    expect(renderRepositoryFiles(parsed.manifests, platformKinds, options)).toEqual(
      [...files].sort((a, b) => (a.path < b.path ? -1 : 1)),
    );
    // A repository that does not list src as a root: the file there has to say its path.
    const limit = parsed.manifests.filter((manifest) => manifest.path === "lending/limit");
    expect(
      renderRepositoryFiles(limit, platformKinds, { folder: "platform", roots: [] })[0]?.content,
    ).toBe('path: lending/limit\nschemaVersion: 1\nbody:\n  default: "5"\n');
  });

  test("a file named for the path moves with a rename, and one that says its path stays", () => {
    expect(
      movedFile("src/lending/limit.variable.yaml", "variable", "lending/limit", "lending/cap"),
    ).toBe("src/lending/cap.variable.yaml");
    expect(
      movedFile("tools/keep.variable.yaml", "variable", "lending/retention", "lending/keep"),
    ).toBe("tools/keep.variable.yaml");
  });

  test("two files say the same whatever their comments, order and quoting, and source only when identical", () => {
    expect(
      sameResourceFile(
        "a.variable.yaml",
        "# Ours\nbody: { default: '5' }\nschemaVersion: 1\n",
        'schemaVersion: 1\nbody:\n  default: "5"\n',
      ),
    ).toBe(true);
    expect(
      sameResourceFile(
        "a.variable.yaml",
        "schemaVersion: 1\nbody: {}\n",
        "schemaVersion: 2\nbody: {}\n",
      ),
    ).toBe(false);
    expect(sameResourceFile("a.script.ts", "export default 1;\n", "export default 1; \n")).toBe(
      false,
    );
  });
});

describe("a change written into a file as its author wrote it", () => {
  const written = [
    "# How the desk lends.",
    "schemaVersion: 1",
    "",
    "body:",
    "  # Two weeks, unless the desk says otherwise.",
    "  default: '14' # days",
    "  description: How long a loan lasts.",
    "  tags: [lending, desk]",
    "",
  ].join("\n");

  test("only what is said differently changes: comments, quotes, blank lines and order stay", () => {
    const next =
      'schemaVersion: 1\nbody:\n  description: How long a loan lasts.\n  default: "21"\n  tags:\n    - lending\n    - desk\n';
    expect(ontoWritten(written, next)).toBe(written.replace("'14'", "'21'"));
    expect(ontoWritten(written, written)).toBe(written);
  });

  test("a key that is new goes where it belongs, and one that is gone leaves with its comment", () => {
    const next =
      "key: loans/days\ntitle: Loan length\nschemaVersion: 1\nbody:\n  description: How long a loan lasts.\n  tags:\n    - lending\n";
    expect(ontoWritten(written, next)).toBe(
      [
        "# How the desk lends.",
        "key: loans/days",
        "title: Loan length",
        "schemaVersion: 1",
        "",
        "body:",
        "  description: How long a loan lasts.",
        "  tags: [lending]",
        "",
      ].join("\n"),
    );
  });

  test("what it gives always says what was to be said, or is the console's own form", () => {
    const cases = [
      // A value of another shape.
      "schemaVersion: 1\nbody:\n  default:\n    from: env\n  description: How long a loan lasts.\n",
      // A list that grew, and text over several lines.
      'schemaVersion: 1\nbody:\n  default: "14"\n  description: "One line.\\nAnother."\n  tags:\n    - a\n    - b\n    - c\n',
    ];
    for (const next of cases) {
      const result = ontoWritten(written, next);
      expect(sameResourceFile("x.yaml", result, next)).toBe(true);
      expect(result).toContain("# How the desk lends.");
    }
    // An alias would change two places at once: what cannot be kept right is not kept.
    const shared = "schemaVersion: 1\nbody:\n  a: &one { n: 1 }\n  b: *one\n";
    const apart = "schemaVersion: 1\nbody:\n  a:\n    n: 2\n  b:\n    n: 1\n";
    expect(sameResourceFile("x.yaml", ontoWritten(shared, apart), apart)).toBe(true);
    // A file that cannot be read is replaced.
    expect(ontoWritten("body: [unclosed", cases[0] as string)).toBe(cases[0]);
  });
});

describe("volvel.yaml's entry and resources stay inside the repository (D65)", () => {
  test("a path that climbs out is a problem, for the CLI and git sync alike", () => {
    for (const bad of ["../outside", "platform/../../x", ".."]) {
      const read = parseRepositoryConfig(`resources: ${bad}\n`);
      expect(read.problems, bad).toEqual([
        "volvel.yaml: resources must be a path inside the repository, with `/` between its folders. It cannot use `..` to leave the repository.",
      ]);
      expect(read.config.resources).toBeUndefined();
    }
    expect(parseRepositoryConfig("entry: ../src/index.ts\n").problems).toEqual([
      "volvel.yaml: entry must be a path inside the repository, with `/` between its folders. It cannot use `..` to leave the repository.",
    ]);
    expect(parseRepositoryConfig("resources: infra/volvel\n").config.resources).toBe(
      "infra/volvel",
    );
  });

  test("a path with a backslash or a drive is a problem too, by the rule a resource's file follows", () => {
    for (const bad of ["'infra\\volvel'", "C:/volvel", "'c:volvel'", "infra//volvel"]) {
      expect(parseRepositoryConfig(`resources: ${bad}\n`).problems, bad).toEqual([
        "volvel.yaml: resources must be a path inside the repository, with `/` between its folders. It cannot use `..` to leave the repository.",
      ]);
    }
  });
});

describe("the file a resource is kept in", () => {
  const limit = (file: string): BundleManifest => ({
    kind: "variable",
    schemaVersion: 1,
    path: "lending/limit",
    ownership: "ui",
    body: { default: "1" },
    source: { file, generated: false },
  });
  const outside = [
    "../outside/limit.variable.yaml",
    "src/../../limit.variable.yaml",
    "./limit.variable.yaml",
    "src/./limit.variable.yaml",
    "/etc/limit.variable.yaml",
    "src//limit.variable.yaml",
    "src\\limit.variable.yaml",
    "C:/limit.variable.yaml",
    "c:limit.variable.yaml",
    "src/limit\u0000.variable.yaml",
    "src/\n/../limit.variable.yaml",
    ".config/limit.variable.yaml",
    ".git/hooks/limit.variable.yaml",
    ".GIT/limit.variable.yaml",
    ".github/workflows/limit.variable.yaml",
    ".claude/skills/limit.variable.yaml",
    "src/.git/limit.variable.yaml",
    "git~1/limit.variable.yaml",
    "src/GIT~1/limit.variable.yaml",
    "node_modules/limit/limit.variable.yaml",
    "src/dist/limit.variable.yaml",
    "build/limit.variable.yaml",
    "src/a:b/limit.variable.yaml",
    "src/limit.variable.yaml:stream",
  ];

  test("is a path inside the repository, with `/` between its folders", () => {
    for (const good of [
      "src/lending/limit.variable.yaml",
      "src/a..b/limit.variable.yaml",
      "src/git~2/limit.variable.yaml",
      "src/builds/dist-old/limit.variable.yaml",
      "src/build.variable.yaml",
      "limit.variable.yaml",
    ]) {
      expect(checkBundleManifests([limit(good)]), good).toEqual([]);
    }
    for (const bad of outside) {
      expect(checkBundleManifests([limit(bad)]), bad).toEqual([
        expect.stringContaining(
          `lending/limit (variable): /source/file ${bad.includes("\u0000") ? "has a null character" : "must match pattern"}`,
        ),
      ]);
    }
  });

  test("stored with a path that leads out of the repository, it is written in the console's folder", () => {
    for (const bad of outside) {
      expect(fileOf(limit(bad), { folder: "platform" }), bad).toBe(
        "platform/lending/limit.variable.yaml",
      );
      expect(
        renderRepositoryFiles([limit(bad)], platformKinds, { folder: "platform", roots: [] }).map(
          (file) => file.path,
        ),
        bad,
      ).toEqual(["platform/lending/limit.variable.yaml"]);
    }
    // A console folder may be named as a folder a build never reads: its file is the console's.
    const { source: _source, ...build } = { ...limit("x"), path: "build/deploy" };
    expect(fileOf(build, { folder: "platform" })).toBe("platform/build/deploy.variable.yaml");
    expect(isRepositoryPath("platform/build/deploy.variable.yaml")).toBe(true);
    expect(isSourceFile("platform/build/deploy.variable.yaml")).toBe(false);
    expect(fileOf(limit("src/lending/limit.variable.yaml"), { folder: "platform" })).toBe(
      "src/lending/limit.variable.yaml",
    );
  });
});

describe("a folder's file (decision 0031)", () => {
  const kinds = new Set(platformKinds.map((kind) => kind.kind));
  const folder =
    "title: VetBase\nschemaVersion: 1\nbody:\n  description: Copies VetBase visits each night.\n";
  const model = (path: string): BundleManifest => ({
    kind: "model",
    schemaVersion: 1,
    path,
    ownership: "ui",
    body: { sql: "select 1 as one" },
  });
  const of = (path: string, body: Record<string, unknown> = {}): BundleManifest => ({
    kind: "folder",
    schemaVersion: 1,
    path,
    ownership: "ui",
    body,
  });

  test("is <folder>/folder.yaml, and its path is <folder>/folder, in all four naming functions", () => {
    expect(resourceFileName("folder", "vetbase/folder")).toBe("vetbase/folder.yaml");
    expect(resourceFileName("folder", "clinics/vetbase/folder")).toBe(
      "clinics/vetbase/folder.yaml",
    );
    expect(resourceOfFile("vetbase/folder.yaml")).toBe("vetbase/folder");
    expect(resourceOfFile("clinics/vetbase/folder.yaml")).toBe("clinics/vetbase/folder");
    // A folder of pages keeps its file beside them.
    expect(resourceOfFile("docs/handbook/folder.yaml")).toBe("handbook/folder");
    // A pipeline.yaml is read as the folder's file.
    expect(resourceOfFile("vetbase/pipeline.yaml")).toBe("vetbase/folder");
    // A model named pipeline is a model.
    expect(resourceOfFile("vetbase/pipeline.model.yaml")).toBe("vetbase/pipeline");
    expect(fileOf(of("vetbase/folder"), { folder: "platform" })).toBe(
      "platform/vetbase/folder.yaml",
    );
    expect(
      fileOf(
        { ...of("lab/folder"), source: { file: "src/lab/folder.yaml", generated: false } },
        { folder: "platform" },
      ),
    ).toBe("src/lab/folder.yaml");
    // A pipeline.yaml found is written as the folder.yaml beside it.
    expect(
      fileOf(
        { ...of("lab/folder"), source: { file: "src/lab/pipeline.yaml", generated: false } },
        { folder: "platform" },
      ),
    ).toBe("src/lab/folder.yaml");
    expect(isResourceFile("platform/vetbase/folder.yaml", kinds)).toBe(true);
    expect(isResourceFile("platform/vetbase/pipeline.yaml", kinds)).toBe(true);
    expect(isResourceFile("platform/vetbase/folder.yaml", new Set(["model"]))).toBe(false);
  });

  test("is read from the folder the console writes to, and written back as the same bytes", () => {
    const read = parseResourceFiles([
      { path: "vetbase/folder.yaml", content: folder },
      {
        path: "vetbase/visits.model.yaml",
        content: "schemaVersion: 1\nbody:\n  sql: |\n    select 1 as one\n",
      },
    ]);
    expect(read.problems).toEqual([]);
    expect(read.warnings).toEqual([]);
    const found = read.manifests.find((one) => one.kind === "folder");
    expect(found).toMatchObject({
      kind: "folder",
      path: "vetbase/folder",
      title: "VetBase",
      body: { description: "Copies VetBase visits each night." },
    });
    expect(renderResourceFiles([found as BundleManifest], platformKinds)).toEqual([
      { path: "vetbase/folder.yaml", content: folder },
    ]);
  });

  test("the same folder made as a manifest gives the same file as one written by hand", () => {
    const made: BundleManifest = {
      ...of("vetbase/folder", { description: "Copies VetBase visits each night." }),
      title: "VetBase",
    };
    expect(renderResourceFiles([made], platformKinds)[0]?.content).toBe(folder);
  });

  test("a pipeline.yaml is read as the folder's file, with a warning, and both at once are refused", () => {
    const read = parseRepositoryFiles(
      [{ path: "platform/vetbase/pipeline.yaml", content: folder }],
      { folder: "platform", roots: [], kinds },
    );
    expect(read.problems).toEqual([]);
    expect(read.warnings).toEqual([
      "platform/vetbase/pipeline.yaml is now platform/vetbase/folder.yaml. Run volvel upgrade to rename it.",
    ]);
    expect(read.manifests).toMatchObject([{ kind: "folder", path: "vetbase/folder" }]);
    // Where the console writes, it is written back as the folder.yaml it becomes.
    expect(read.manifests[0]?.source).toBeUndefined();
    expect(
      renderRepositoryFiles(read.manifests, platformKinds, { folder: "platform", roots: [] }).map(
        (one) => one.path,
      ),
    ).toEqual(["platform/vetbase/folder.yaml"]);
    const both = parseRepositoryFiles(
      [
        { path: "platform/vetbase/pipeline.yaml", content: folder },
        { path: "platform/vetbase/folder.yaml", content: folder },
      ],
      { folder: "platform", roots: [], kinds },
    );
    expect(both.problems).toEqual([
      "platform/vetbase/pipeline.yaml: platform/vetbase has a folder.yaml too. Keep folder.yaml, which replaces pipeline.yaml, and remove pipeline.yaml.",
    ]);
  });

  test("a file named as other kinds are is refused, naming the file it is to be", () => {
    expect(parseResourceFiles([{ path: "vetbase.folder.yaml", content: folder }]).problems).toEqual(
      ["vetbase.folder.yaml: a folder's file is vetbase/folder.yaml, in the folder it names."],
    );
    expect(
      parseResourceFiles([{ path: "vetbase.pipeline.yaml", content: folder }]).problems,
    ).toEqual([
      "vetbase.pipeline.yaml: a folder's file is vetbase/folder.yaml, in the folder it names.",
    ]);
    const repository = parseRepositoryFiles(
      [{ path: "platform/vetbase.folder.yaml", content: folder }],
      { folder: "platform", roots: [], kinds },
    );
    expect(repository.problems).toEqual([
      "platform/vetbase.folder.yaml: a folder's file is platform/vetbase/folder.yaml, in the folder it names.",
    ]);
  });

  test("one at the top of a folder of resources or of pages is refused, and one outside every root is nobody's", () => {
    expect(parseResourceFiles([{ path: "folder.yaml", content: folder }]).problems).toEqual([
      "folder.yaml: the top of a folder of resources is not a folder, so it has no folder.yaml. Keep it in the folder it names, as <folder>/folder.yaml.",
    ]);
    expect(parseResourceFiles([{ path: "docs/folder.yaml", content: folder }]).problems).toEqual([
      "docs/folder.yaml: the top of a folder of resources is not a folder, so it has no folder.yaml. Keep it in the folder it names, as <folder>/folder.yaml.",
    ]);
    const read = parseRepositoryFiles(
      [
        { path: "platform/folder.yaml", content: folder },
        { path: "platform/docs/folder.yaml", content: folder },
        // A CI system's files of the same names.
        { path: "ci/pipeline.yaml", content: "jobs: []\n" },
        { path: "pipeline.yaml", content: "jobs: []\n" },
        { path: "ci/folder.yaml", content: "jobs: []\n" },
      ],
      { folder: "platform", roots: [], kinds },
    );
    expect(read.problems).toEqual([
      "platform/docs/folder.yaml: the top of a folder of resources is not a folder, so it has no folder.yaml. Keep it in the folder it names, as <folder>/folder.yaml.",
      "platform/folder.yaml: the top of a folder of resources is not a folder, so it has no folder.yaml. Keep it in the folder it names, as <folder>/folder.yaml.",
    ]);
    expect(read.manifests).toEqual([]);
  });

  test("its path comes from its place under a root or a docs root, and it is written back where it was found", () => {
    const files = [
      { path: "platform/vetbase/folder.yaml", content: folder },
      { path: "src/lab/folder.yaml", content: "# Ours\nschemaVersion: 1\nbody: {}\n" },
      { path: "platform/docs/handbook/folder.yaml", content: "schemaVersion: 1\nbody: {}\n" },
      { path: "guides/billing/folder.yaml", content: "schemaVersion: 1\nbody: {}\n" },
    ];
    const options = { folder: "platform", roots: ["src"] };
    const read = parseRepositoryFiles(files, {
      ...options,
      kinds,
      docs: ["platform/docs", "guides"],
    });
    expect(read.problems).toEqual([]);
    expect(read.manifests.map((one) => [one.kind, one.path, one.source?.file])).toEqual([
      ["folder", "billing/folder", "guides/billing/folder.yaml"],
      ["folder", "handbook/folder", "platform/docs/handbook/folder.yaml"],
      ["folder", "vetbase/folder", undefined],
      ["folder", "lab/folder", "src/lab/folder.yaml"],
    ]);
    const written = renderRepositoryFiles(read.manifests, platformKinds, options);
    expect(written.map((one) => one.path)).toEqual([
      "guides/billing/folder.yaml",
      "platform/docs/handbook/folder.yaml",
      "platform/vetbase/folder.yaml",
      "src/lab/folder.yaml",
    ]);
    // None of them says its path: its place says it.
    expect(written.some((one) => one.content.includes("path:"))).toBe(false);
  });

  test("a docs folder's file beside its pages and in the resource folder at once is refused", () => {
    const read = parseRepositoryFiles(
      [
        { path: "platform/docs/handbook/folder.yaml", content: folder },
        { path: "platform/handbook/folder.yaml", content: folder },
      ],
      { folder: "platform", roots: [], kinds },
    );
    expect(read.problems).toEqual([
      "platform/handbook/folder.yaml: the path handbook/folder is already used by platform/docs/handbook/folder.yaml.",
    ]);
  });

  test("its file says no path but its folder's", () => {
    const read = parseResourceFiles([
      { path: "vetbase/folder.yaml", content: `path: lab/folder\n${folder}` },
    ]);
    expect(read.problems).toEqual([
      "vetbase/folder.yaml: a folder's file is named by the folder it is in, and says no path of its own. Move the file to lab/folder.yaml.",
    ]);
  });

  test("moves with its folder, and a pipeline.yaml moves as a folder.yaml", () => {
    expect(
      movedFile("platform/vetbase/folder.yaml", "folder", "vetbase/folder", "clinics/folder"),
    ).toBe("platform/clinics/folder.yaml");
    expect(
      movedFile("vetbase/folder.yaml", "folder", "vetbase/folder", "clinics/vetbase/folder"),
    ).toBe("clinics/vetbase/folder.yaml");
    expect(
      movedFile("platform/vetbase/pipeline.yaml", "folder", "vetbase/folder", "clinics/folder"),
    ).toBe("platform/clinics/folder.yaml");
    expect(
      movedFile("platform/docs/handbook/folder.yaml", "folder", "handbook/folder", "guide/folder"),
    ).toBe("platform/docs/guide/folder.yaml");
  });

  test("holds a description, an icon and an order and nothing else, as the deploy checks it", () => {
    expect(
      checkBundleManifests([
        model("vetbase/visits"),
        of("vetbase/folder", { description: "Visits.", icon: "package", order: ["visits"] }),
      ]),
    ).toEqual([]);
    // A folder of models with no file is a pipeline still.
    expect(checkBundleManifests([model("vetbase/visits")])).toEqual([]);
    expect(
      checkBundleManifests([
        model("vetbase/visits"),
        of("vetbase/folder", { description: "Visits.", owner: "me" }),
      ]),
    ).toEqual(["vetbase/folder (folder): /body must NOT have additional properties (owner)"]);
    expect(
      checkBundleManifests([
        model("vetbase/visits"),
        of("vetbase/folder", { description: "x".repeat(501) }),
      ]),
    ).toHaveLength(1);
    expect(
      checkBundleManifests([model("vetbase/visits"), of("vetbase/folder", { icon: "Big Box" })]),
    ).toHaveLength(1);
  });

  test("over an empty folder is refused, and anything at any depth fills it", () => {
    const words = [
      "vetbase has a folder.yaml and nothing in it. Add something to the folder, or remove the file.",
    ];
    expect(checkBundleManifests([of("vetbase/folder")])).toEqual(words);
    // Another folder's file is not something in it.
    expect(checkBundleManifests([of("vetbase/folder"), of("vetbase/old/folder")])).toEqual([
      ...words,
      "vetbase/old has a folder.yaml and nothing in it. Add something to the folder, or remove the file.",
    ]);
    expect(checkBundleManifests([of("vetbase/folder"), model("vetbase/old/visits")])).toEqual([]);
    // What is beside the folder is not in it.
    expect(checkBundleManifests([of("vetbase/folder"), model("vetbase_old/visits")])).toEqual(
      words,
    );
  });

  test("is at <folder>/folder, and no other kind's path ends in folder", () => {
    expect(checkBundleManifests([of("folder")])).toContain(
      "folder (folder): a folder's file is at <folder>/folder, kept as <folder>/folder.yaml. The top of the workspace is not a folder, so it has no file.",
    );
    expect(checkBundleManifests([of("vetbase"), model("vetbase/visits")])).toEqual([
      "vetbase (folder): a folder's file is at <folder>/folder, kept as <folder>/folder.yaml. The top of the workspace is not a folder, so it has no file.",
    ]);
    expect(checkBundleManifests([model("reports/folder")])).toEqual([
      "reports/folder (model): reports/folder is the path of a folder's file. Give the model another name.",
    ]);
    expect(folderPathProblem("data_source", "folder")).toBe(
      "folder is the path of a folder's file. Give the data source another name.",
    );
    expect(folderPathProblem("model", "reports/folders")).toBeUndefined();
  });

  test("a pipeline's file from before 0.13 is read as the folder's file", () => {
    const old: BundleManifest = {
      kind: "pipeline",
      schemaVersion: 1,
      path: "vetbase",
      ownership: "ui",
      body: { description: "Visits." },
    };
    expect(asFolderFile(old)).toEqual({ ...old, kind: "folder", path: "vetbase/folder" });
    expect(asFolderFile({ ...old, key: "vetbase" })).toEqual({
      ...old,
      kind: "folder",
      path: "vetbase/folder",
    });
    // A key that was not its path stays its key.
    expect(asFolderFile({ ...old, key: "lab" })).toMatchObject({
      key: "lab",
      path: "vetbase/folder",
    });
    const table = model("vetbase/visits");
    expect(asFolderFile(table)).toBe(table);
  });
});

describe("a docs folder's file is kept beside its pages (decision 0031, #846)", () => {
  const kinds = new Set(platformKinds.map((kind) => kind.kind));
  const at = (kind: string, path: string, body: Record<string, unknown> = {}): BundleManifest => ({
    kind,
    schemaVersion: 1,
    path,
    ownership: "ui",
    body,
  });
  const page = (path: string) => at("doc", path, { source: "# A page\n" });

  test("a folder of pages only is one whose every item, at any depth, is a page", () => {
    expect(
      [
        ...pagesOnlyFolders([
          page("guide/index"),
          page("guide/start/first"),
          at("folder", "guide/folder"),
          at("folder", "guide/start/folder"),
          page("handbook/index"),
          at("table", "handbook/desk/rota"),
          at("table", "inventory"),
          at("model", "inventory/counts"),
          at("folder", "inventory/folder"),
        ]),
      ].sort(),
    ).toEqual(["guide", "guide/start"]);
    // A folder that holds nothing but its own file holds no pages.
    expect([...pagesOnlyFolders([at("folder", "empty/folder")])]).toEqual([]);
  });

  test("the console writes its file under the docs root, and any other folder's file in the resource folder", () => {
    const only = new Set(["guide"]);
    expect(resourceFileName("folder", "guide/folder", only)).toBe("docs/guide/folder.yaml");
    expect(resourceFileName("folder", "inventory/folder", only)).toBe("inventory/folder.yaml");
    // With nothing known of the folder, it is the resource folder, as before.
    expect(resourceFileName("folder", "guide/folder")).toBe("guide/folder.yaml");
    expect(fileOf(at("folder", "guide/folder"), { folder: "platform", pagesOnly: only })).toBe(
      "platform/docs/guide/folder.yaml",
    );
    const workspace = [
      page("guide/index"),
      at("folder", "guide/folder", { order: ["index"] }),
      at("table", "inventory"),
      at("model", "inventory/counts", { sql: "select 1 as one" }),
      at("folder", "inventory/folder", { title: "Inventory" }),
    ];
    const names = (files: { path: string }[]) =>
      files.map((file) => file.path).filter((path) => path.endsWith("folder.yaml"));
    // Rendered with the others, each knows what its folder holds.
    expect(names(renderResourceFiles(workspace, platformKinds))).toEqual([
      "docs/guide/folder.yaml",
      "inventory/folder.yaml",
    ]);
    expect(
      names(renderRepositoryFiles(workspace, platformKinds, { folder: "platform", roots: [] })),
    ).toEqual(["platform/docs/guide/folder.yaml", "platform/inventory/folder.yaml"]);
    // Rendered one at a time, it is told.
    expect(
      renderRepositoryFiles([workspace[1] as BundleManifest], platformKinds, {
        folder: "platform",
        roots: [],
        pagesOnly: pagesOnlyFolders(workspace),
      }).map((file) => file.path),
    ).toEqual(["platform/docs/guide/folder.yaml"]);
  });

  test("a new page, and the file of a folder of pages, go in a folder that docs: names, and are read back (#990)", () => {
    const workspace = [
      page("guide/index"),
      at("folder", "guide/folder", { order: ["index"] }),
      at("variable", "inventory/limit", { default: "1" }),
      at("folder", "inventory/folder", { title: "Inventory" }),
    ];
    const written = (docs: string[], folder = "platform") => {
      const roots: string[] = [];
      const files = renderRepositoryFiles(workspace, platformKinds, { folder, roots, docs });
      const read = parseRepositoryFiles(files, { folder, roots, kinds, docs });
      expect(read.problems, docs.join()).toEqual([]);
      expect(
        read.manifests
          .map(({ source: _, ...one }) => one)
          .sort((a, b) => (a.path < b.path ? -1 : 1)),
        docs.join(),
      ).toEqual([...workspace].sort((a, b) => (a.path < b.path ? -1 : 1)));
      return files.map((file) => file.path).filter((path) => path.includes("guide"));
    };
    expect(written(["handbook"])).toEqual([
      "handbook/guide/folder.yaml",
      "handbook/guide/index.md",
    ]);
    // The console's own folder of pages stays the place, wherever it is in the list.
    expect(written(["handbook", "platform/docs"])).toEqual([
      "platform/docs/guide/folder.yaml",
      "platform/docs/guide/index.md",
    ]);
    // The resource folder itself may be the folder of pages.
    expect(written(["platform"])).toEqual([
      "platform/guide/folder.yaml",
      "platform/guide/index.md",
    ]);
    // One inside another would read the page as another page: it goes where it is itself.
    expect(written(["platform/docs", "platform/docs/guide"])).toEqual([
      "platform/docs/guide/guide/folder.yaml",
      "platform/docs/guide/guide/index.md",
    ]);
    // A folder outside the repository, or one no build reads, is not a place to write to.
    expect(written(["../notes", "build/pages", "handbook"])).toEqual([
      "handbook/guide/folder.yaml",
      "handbook/guide/index.md",
    ]);
  });

  test("a file in either place the console writes is the console's, and one elsewhere stays where it is", () => {
    const folder = "schemaVersion: 1\nbody:\n  order: [index]\n";
    const pages = [
      { path: "platform/docs/guide/index.md", content: "---\ntitle: Guide\n---\n\nHi.\n" },
      { path: "platform/docs/mixed/index.md", content: "---\ntitle: Mixed\n---\n\nHi.\n" },
      {
        path: "platform/mixed/rota.table.yaml",
        content: "schemaVersion: 1\nbody:\n  columns:\n    who:\n      type: text\n",
      },
    ];
    const read = (place: string, mixed = "platform/mixed/folder.yaml") =>
      parseRepositoryFiles(
        [...pages, { path: place, content: folder }, { path: mixed, content: folder }],
        { folder: "platform", roots: [], kinds },
      );
    const sourceOf = (parsed: ReturnType<typeof read>, path: string) =>
      parsed.manifests.find((manifest) => manifest.path === path)?.source?.file;
    // Beside its pages, where the console writes it now.
    const beside = read("platform/docs/guide/folder.yaml");
    expect(beside.problems).toEqual([]);
    expect(sourceOf(beside, "guide/folder")).toBeUndefined();
    // In the resource folder, where the console wrote it before: still the console's, so the next
    // write moves it beside its pages.
    const before = read("platform/guide/folder.yaml");
    expect(before.problems).toEqual([]);
    expect(sourceOf(before, "guide/folder")).toBeUndefined();
    expect(
      renderRepositoryFiles(before.manifests, platformKinds, { folder: "platform", roots: [] })
        .map((file) => file.path)
        .filter((path) => path.endsWith("folder.yaml")),
    ).toEqual(["platform/docs/guide/folder.yaml", "platform/mixed/folder.yaml"]);
    // A folder that holds more than pages has its file in the resource folder. One a developer
    // keeps beside its pages is theirs, and stays there.
    expect(sourceOf(before, "mixed/folder")).toBeUndefined();
    const kept = read("platform/docs/guide/folder.yaml", "platform/docs/mixed/folder.yaml");
    expect(sourceOf(kept, "mixed/folder")).toBe("platform/docs/mixed/folder.yaml");
  });
});

describe("a problem that says a source has no resource file beside it", () => {
  const timed = (run: () => unknown) => {
    const start = performance.now();
    run();
    return performance.now() - start;
  };
  test("it is told apart by its last line", () => {
    for (const [problem, says] of [
      ["scripts/a.ts: has no a.yaml beside it.", true],
      ["scripts/a.ts: has no  beside it.", true],
      ["scripts/a.ts: has no beside it.", false],
      ["scripts/a.ts: has no a.yaml beside it", false],
      ["scripts/a.ts: is code beside a SQL model.", false],
      ["first line\nscripts/a.ts: has no a.yaml beside it.", true],
      ["scripts/a.ts: has no a\nyaml beside it.", false],
      ["scripts/a.ts: has no a.yaml\r beside it.", false],
      ["x: has no y: has no z beside it.", true],
      [": has no  beside it.", true],
      ["", false],
    ] as const) {
      expect(saysNothingBeside(problem), problem).toBe(says);
    }
  });

  test("a problem of 200 KB is read in under 500 ms", () => {
    const problem = ": has no ".repeat(25_000);
    expect(timed(() => saysNothingBeside(problem))).toBeLessThan(500);
    expect(saysNothingBeside(problem)).toBe(false);
    expect(saysNothingBeside(`${problem} beside it.`)).toBe(true);
  });
});

test("a default of a json column with a number that reading would change is refused, with where it is", () => {
  const table = (value: string, type = "json") => [
    {
      path: "notes.table.yaml",
      content: `schemaVersion: 1\nbody:\n  columns:\n    extra:\n      type: ${type}\n      default: ${value}\n`,
    },
  ];
  const said = parseResourceFiles(table("{ owner: { id: 1234567890123456789 } }")).problems;
  expect(said).toEqual([
    "notes.table.yaml: body/columns/extra/default has the number 1234567890123456789, which has too many digits for a JSON number. Put it in quotes to keep it as text.",
  ]);
  for (const kept of ['{ id: "1234567890123456789" }', "{ a: 1.0, b: 1e2, c: 0.1 }", "0x1F"]) {
    expect(parseResourceFiles(table(kept)).problems).toEqual([]);
  }
});

describe("what the console writes is read back as the same resource", () => {
  const kinds = new Set(platformKinds.map((kind) => kind.kind));
  const at = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
    kind,
    schemaVersion: 1,
    path,
    ownership: "ui",
    body,
  });
  const byPath = (all: readonly BundleManifest[]) =>
    [...all].sort((a, b) => (a.path < b.path ? -1 : 1));
  /** Written as files and read again, among the console's files and in a repository. */
  const comesBack = (...manifests: BundleManifest[]) => {
    const files = renderResourceFiles(manifests, platformKinds);
    const read = parseResourceFiles(files);
    expect(read.problems).toEqual([]);
    expect(byPath(read.manifests)).toEqual(byPath(manifests));
    const options = { folder: "platform", roots: [] };
    const kept = parseRepositoryFiles(renderRepositoryFiles(manifests, platformKinds, options), {
      ...options,
      kinds,
    });
    expect(kept.problems).toEqual([]);
    expect(byPath(kept.manifests)).toEqual(byPath(manifests));
    return files;
  };

  test("a model's SQL that ends in a line of spaces or tabs is still a block (#987)", () => {
    for (const sql of ["select 1\n  ", "select 1\n\t", "  select 1\n\n \t ", "select 1\n  \n\n "]) {
      const [file] = comesBack(
        at("model", "a", { sql, tests: [{ name: "one", sql }], writeMode: "replace" }),
      );
      expect(file?.content, JSON.stringify(sql)).toMatch(/^ {2}sql: \|/m);
      expect(modelPlace("a.model.yaml", file?.content ?? "")).toMatchObject({
        place: { tests: { 0: expect.anything() } },
      });
    }
  });

  test("a model's SQL a block cannot hold is read from its quotes, and any other in quotes is refused (#987, #989)", () => {
    for (const sql of ["select '\u001b[0m'", "select '\u0005'\nfrom t", " ", "\t", " \n", "\n "]) {
      const [file] = comesBack(at("model", "a", { sql }));
      const placed = modelPlace("a.model.yaml", file?.content ?? "");
      if (!placed || !("place" in placed)) throw new Error(JSON.stringify(placed));
      // No line of it is a line of the file: a problem is said where the SQL is.
      expect(placed.place).toMatchObject({ line: 3, quoted: true });
      expect(fileAt(placed.place, { line: 2, column: 6 })).toEqual({ line: 3, column: 1 });
    }
    expect(
      parseResourceFiles([
        { path: "a.model.yaml", content: 'schemaVersion: 1\nbody:\n  sql: "select 1\\n  "\n' },
      ]).problems,
    ).toHaveLength(1);
  });

  test("text of only spaces, tabs and line ends is the same, wherever it is (#989)", () => {
    let texts = [""];
    for (let length = 1; length <= 5; length += 1) {
      texts = texts.flatMap((text) => [" ", "\t", "\n"].map((next) => `${text}${next}`));
      for (const text of texts) {
        comesBack(
          at("flow", "a", { nodes: { one: { label: text } }, edges: [text], notes: { [text]: 1 } }),
        );
      }
    }
  });

  test("a field may have a name every object has (#994)", () => {
    const names = ["__proto__", "constructor", "toString"];
    const fields = Object.fromEntries(names.map((name) => [name, { type: "string" }]));
    const [file] = comesBack(
      at("event", "a", { payload: { type: "object", properties: fields, required: names } }),
      at("variable", "b", { default: "1", ...fields }),
    );
    for (const name of names) expect(file?.content).toContain(`      ${name}:\n`);
  });

  test("a file is written as it was before where that was right", () => {
    const [file] = renderResourceFiles(
      [at("model", "a", { description: "one\ntwo\n", sql: "select 1", note: "\n" })],
      platformKinds,
    );
    expect(file?.content).toBe(
      "schemaVersion: 1\nbody:\n  description: |\n    one\n    two\n  sql: |-\n    select 1\n  note: |+\n    \n",
    );
  });

  test("a change laid into a file as its author wrote it is one the reader takes (#987)", () => {
    const next = (sql: string) =>
      renderResourceFiles([at("model", "a", { sql })], platformKinds)[0]?.content ?? "";
    const written = "# Daily.\nschemaVersion: 1\nbody:\n  sql: |\n    select 1\n";
    const laid = ontoWritten(written, next("select 2\n  "));
    expect(laid).toMatch(/^# Daily\./);
    expect(parseResourceFiles([{ path: "a.model.yaml", content: laid }])).toMatchObject({
      problems: [],
      manifests: [{ body: { sql: "select 2\n  " } }],
    });
    // A code model that became a SQL model: the file has no block to lay the SQL into.
    const code = "# Feed.\nschemaVersion: 1\nbody:\n  language: typescript\n";
    expect(
      parseResourceFiles([{ path: "a.model.yaml", content: ontoWritten(code, next("select 3")) }]),
    ).toMatchObject({ problems: [], manifests: [{ body: { sql: "select 3" } }] });
  });

  test("the folder docs, and a folder in it, have files that name them and no other folder (#988)", () => {
    const names = (files: { path: string }[]) => files.map((file) => file.path);
    expect(names(comesBack(at("folder", "docs/folder", {})))).toEqual(["docs/docs/folder.yaml"]);
    expect(
      names(
        comesBack(
          at("folder", "docs/guide/folder", { title: "Under docs" }),
          at("variable", "docs/guide/a", { default: "1" }),
          at("folder", "guide/folder", { title: "Pages" }),
          at("doc", "guide/index", { source: "# A page\n" }),
        ),
      ),
    ).toEqual([
      "docs/docs/guide/folder.yaml",
      "docs/guide/a.variable.yaml",
      "docs/guide/folder.yaml",
      "docs/guide/index.md",
    ]);
    // Where the pages are elsewhere, nothing else has that place, and the file is with the others.
    const options = { folder: "platform", roots: [], docs: ["handbook"] };
    const folder = at("folder", "docs/guide/folder", {});
    const files = renderRepositoryFiles([folder], platformKinds, options);
    expect(names(files)).toEqual(["platform/docs/guide/folder.yaml"]);
    expect(parseRepositoryFiles(files, { ...options, kinds }).manifests).toEqual([folder]);
    // A folder of pages inside the resource folder has the place of the folder of its name.
    const inside = { ...options, docs: ["platform/handbook"] };
    const read = parseRepositoryFiles(
      renderRepositoryFiles([at("folder", "handbook/folder", {})], platformKinds, inside),
      { ...inside, kinds },
    );
    expect(read.problems).toEqual([]);
    expect(read.manifests.map((one) => one.path)).toEqual(["handbook/folder"]);
  });

  test("the schema of a file refuses a path or a key over 255 characters and a blank title (#991)", () => {
    const schema = JSON.parse(renderSchemas()["files/variable.v1.schema.json"] ?? "{}");
    const wrong = (said: Record<string, unknown>) =>
      validateJson(schema, { schemaVersion: 1, body: { default: "1" }, ...said }, "", true).length;
    const long = (length: number) => "a".repeat(length);
    expect(wrong({ path: long(255), key: long(255), title: " A title" })).toBe(0);
    for (const said of [{ path: long(256) }, { key: long(256) }, { title: " " }]) {
      expect(wrong(said), Object.keys(said)[0]).toBeGreaterThan(0);
    }
  });
});

test("a list of volvel.yaml holds each folder once, and at most 1,000 of them", () => {
  const said = (length: number) =>
    parseRepositoryConfig(
      `ignore:\n${Array.from({ length }, (_, one) => `  - a/${one}\n`).join("")}`,
    );
  expect(parseRepositoryConfig("ignore: [old, ./old/, new]").config.ignore).toEqual(["old", "new"]);
  expect(said(1000).problems).toEqual([]);
  expect(said(1001).problems).toEqual([
    "volvel.yaml: ignore lists 1001 folders, and can list at most 1000. Name a folder that holds several of them instead.",
  ]);
});

test("a file that is not read says which setting to change", () => {
  const say = (file: string, ignore: string[], folder = "platform") =>
    howToRead([file], { folder, ignore });
  expect(say("platform/a/b/x.variable.yaml", ["platform/a", "old", "platform/a/b"])).toBe(
    "The list ignore: in volvel.yaml names platform/a, platform/a/b. Take them out of that list, or move their resources to another folder in the console.",
  );
  // No other folder of the console is read, so a move would not help.
  for (const all of ["platform", "platform/docs"]) {
    expect(say("platform/docs/x.md", [all])).toBe(
      `The list ignore: in volvel.yaml names ${all}. Take it out of that list.`,
    );
  }
  expect(say("platform/build/x.variable.yaml", [])).toBe(
    "Volvel never reads a folder named build, dist or node_modules. Rename the folder in the console.",
  );
  expect(say("build/x.variable.yaml", [], "build")).toBe(
    "Volvel never reads the folder build. Give resources: in volvel.yaml another folder.",
  );
  expect(say("elsewhere/x.md", [])).toContain("Change roots, docs, ignore or resources");
});
