import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundleDigest } from "@volvel/manifest";
import { afterAll, describe, expect, test } from "vitest";
import { BuildError, buildBundle, buildRepository, describeBundle } from "./build.js";
import { run } from "./cli.js";

const example = fileURLToPath(new URL("../../../examples/acme", import.meta.url));
/** The SDK's version, which a release moves: a bundle says it, and asks for cores of its minor. */
const sdkVersion: string = JSON.parse(
  readFileSync(new URL("../../sdk/package.json", import.meta.url), "utf8"),
).version;
const [major, minor] = sdkVersion.split(".").map(Number) as [number, number];
const scratch: string[] = [];
afterAll(() => Promise.all(scratch.map((dir) => rm(dir, { recursive: true }))));

/** A throwaway tenant repository that can import the SDK. */
async function repository(source: string) {
  const dir = await mkdtemp(join(tmpdir(), "tenant-"));
  scratch.push(dir);
  await mkdir(join(dir, "src"));
  await mkdir(join(dir, "node_modules", "@volvel"), { recursive: true });
  await symlink(
    join(example, "node_modules", "@volvel", "sdk"),
    join(dir, "node_modules", "@volvel", "sdk"),
  );
  await writeFile(join(dir, "package.json"), '{"type":"module"}');
  await writeFile(join(dir, "src", "index.ts"), source);
  return dir;
}

const problems = async (source: string) => {
  try {
    await buildBundle({ directory: await repository(source) });
    return [];
  } catch (error) {
    if (error instanceof BuildError) return error.problems;
    throw error;
  }
};

describe("building the example repository", () => {
  test("carries the repository's own TypeScript and a map to it, and no dependency", async () => {
    const bundle = await buildBundle({ directory: example });
    const files = bundle.sources?.files.map((file) => file.path) ?? [];
    expect(files).toContain("src/index.ts");
    expect(files.some((path) => path.includes("node_modules"))).toBe(false);
    expect(JSON.parse(bundle.sources?.map ?? "{}").version).toBe(3);
    expect(bundle.code).not.toContain("sourceMappingURL");
  });

  test("produces one manifest per resource, in deploy order, and one module of code", async () => {
    const bundle = await buildBundle({ directory: example });
    expect(bundle.manifests.map((manifest) => `${manifest.kind} ${manifest.path}`)).toEqual([
      "role roles/order-requester",
      "role roles/public-reader",
      "connection alerts",
      "connection erp",
      "connection shop",
      "variable orders/batch-size",
      "table invoices",
      "table messages",
      "table notices",
      "table orders",
      "event messages/received",
      "event orders/received",
      "event orders/synced",
      "script alerts/run-failed",
      "script core/publish-event",
      "script core/table-write",
      "script orders/check",
      "script orders/receive",
      "script orders/record",
      "script orders/request",
      "script orders/send-to-erp",
      "script orders/sync",
      "schedule orders/sync-every-five-minutes",
      "trigger orders/placed",
      "flow contact",
      "flow orders/handle",
      "theme theme",
      "interface screens/invoices",
      "app invoice-desk",
      "app portal",
      "app public",
      "binding access/customers-orders",
      "binding access/customers-portal",
      "binding access/customers-request",
      "binding access/public-notices",
      "binding access/public-page",
    ]);
    // Acme is YAML first: what the code still defines is the scripts and the two apps made of files.
    // The rest is files (the core steps its contact flow is made of are added by the build as well).
    expect(
      bundle.manifests
        .filter((manifest) => manifest.ownership === "code")
        .map((m) => `${m.kind} ${m.path}`)
        .sort(),
    ).toEqual([
      "app portal",
      "app public",
      "script alerts/run-failed",
      "script orders/check",
      "script orders/receive",
      "script orders/record",
      "script orders/request",
      "script orders/send-to-erp",
      "script orders/sync",
    ]);
    expect(
      bundle.manifests.filter((manifest) => manifest.ownership === "ui").map((m) => m.path),
    ).toEqual(expect.arrayContaining(["orders", "contact", "orders/handle", "core/table-write"]));
    // A bundle that carries them is written as format 3.
    expect(bundle).toMatchObject({
      formatVersion: 5,
      sdkVersion,
      core: { min: `${major}.${minor}.0`, below: `${major}.${minor + 1}.0` },
    });
    expect(bundle.digest).toBe(bundleDigest(bundle));
    expect(describeBundle(bundle)[0]).toContain(bundle.digest.slice(0, 12));

    const pages = (bundle.assets ?? []).filter((asset) => asset.path === "index.html");
    expect(pages.map((asset) => asset.app)).toEqual(["portal", "public"]);
    const scripts = (bundle.assets ?? []).filter((asset) => asset.path.endsWith(".js"));
    expect(scripts.length).toBeGreaterThan(1);
    expect(scripts.every((asset) => asset.contentType.startsWith("text/javascript"))).toBe(true);
    expect((bundle.assets ?? []).some((asset) => asset.path.endsWith(".css"))).toBe(true);

    const sync = bundle.manifests.find((manifest) => manifest.path === "orders/sync");
    expect(sync).toMatchObject({
      ownership: "code",
      schemaVersion: 1,
      body: {
        entry: "syncOrders",
        timeoutSeconds: 120,
        retries: { limit: 3, delaySeconds: 30, backoff: true },
        concurrency: 1,
        uses: {
          connections: ["shop", "erp"],
          secrets: [],
          variables: ["orders/batch-size"],
          events: ["orders/synced"],
        },
        onFailure: { script: "alerts/run-failed", notify: "alerts" },
        input: { type: "object", properties: { since: { type: "string" } } },
        output: { type: "object", required: ["sent", "skipped"] },
      },
    });
    // The flow is written as nodes and edges, and that is exactly what the manifest holds.
    const flow = bundle.manifests.find((manifest) => manifest.path === "orders/handle");
    expect(flow?.body).toMatchObject({
      nodes: {
        from_event: { type: "trigger", trigger: { type: "event", event: "orders/received" } },
        by_hand: { type: "trigger", trigger: { type: "manual" } },
        check: { type: "script", script: "orders/check", input: "{'order': trigger}" },
        route: {
          type: "branch",
          cases: [
            { name: "invalid", when: "!steps.check.output.valid" },
            { name: "large", when: "trigger.total > 1000.0" },
          ],
        },
        approve: { type: "approval", title: "Approve a large order" },
      },
    });
    const edges = (flow?.body.edges ?? []) as object[];
    expect(edges).toContainEqual({
      from: "route",
      to: "approve",
      output: "large",
    });
    expect(edges).toContainEqual({
      from: "send",
      to: "report",
      error: true,
    });
    // No manifest names a workspace: the same bundle deploys anywhere.
    expect(bundle.manifests.every((manifest) => !("workspace" in manifest))).toBe(true);
    // The code is self-contained and exports each script under its entry name.
    const file = join(dirname(example), "acme", ".platform", "check.mjs");
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bundle.code);
    const loaded = await import(file);
    await rm(file);
    expect(typeof loaded.syncOrders.execute).toBe("function");
  });

  test("building twice gives the same digest", async () => {
    const [first, second] = [
      await buildBundle({ directory: example }),
      await buildBundle({ directory: example }),
    ];
    expect(first.digest).toBe(second.digest);
  });
});

describe("a repository with mistakes", () => {
  const head = 'import { defineScript, defineSchedule, defineConnection, z } from "@volvel/sdk";\n';
  const script = (extra = "") =>
    `export const s = defineScript({ path: "jobs/a", input: z.object({}), output: z.object({}), ${extra} async run() { return {}; } });\n`;

  test("names the resource and the field", async () => {
    expect(await problems(head + script("timeoutSeconds: 99999,"))).toEqual([
      "jobs/a (script): /body/timeoutSeconds must be <= 3600",
    ]);
    expect(
      await problems(
        `${head}export const s = defineScript({ path: "Bad Path", input: z.object({}), output: z.object({}), async run() { return {}; } });`,
      ),
    ).toEqual([expect.stringContaining("Bad Path (script): /path must match pattern")]);
  });

  test("catches references to things that are not there", async () => {
    expect(
      await problems(
        `${head}${script('connections: ["crm"], onFailure: { script: "jobs/missing" },')}export const every = defineSchedule({ path: "jobs/nightly", script: "jobs/other", cron: "0 2 * * *" });`,
      ),
    ).toEqual([
      'jobs/a (script): connections refers to "crm", which is not a connection in this repository.',
      'jobs/a (script): onFailure.script refers to "jobs/missing", which is not a script in this repository.',
      'jobs/nightly (schedule): script refers to "jobs/other", which is not a script in this repository.',
    ]);
  });

  test("catches a flow that does not hold together", async () => {
    const flowHead = 'import { defineFlow, defineScript, step, trigger, z } from "@volvel/sdk";\n';
    const source = `${flowHead}${script()}export const f = defineFlow({
      path: "flows/broken",
      nodes: {
        start: trigger.manual(),
        work: step.script("jobs/missing", { input: "trigger.n >" }),
        choose: step.branch({ big: "trigger.n > 10.0" }),
        lonely: step.set({ x: "1" }),
      },
      edges: [["start", "work"], ["work", "choose"], ["choose", "work", { when: "huge" }]],
    });`;
    expect(await problems(source)).toEqual([
      'flows/broken (flow): /body/edges/2/output the branch "choose" has no case "huge"',
      "flows/broken (flow): /body/nodes/lonely no trigger leads to this node",
      "flows/broken (flow): /body/nodes/work the flow loops back on itself: work -> choose -> work. Use a foreach to repeat",
      'flows/broken (flow): /body/nodes/work/script refers to "jobs/missing", which is not a script in this repository.',
      expect.stringMatching(
        /^flows\/broken \(flow\): \/body\/nodes\/work\/input is not a valid expression: /,
      ),
    ]);
  });

  test("builds a flow that declares its output and a webhook's body, and names the field of one that is not a schema", async () => {
    const flowHead = 'import { defineFlow, step, trigger, z } from "@volvel/sdk";\n';
    const flow = (output: string, body: string) => `${flowHead}export const f = defineFlow({
      path: "flows/declared",
      output: ${output},
      nodes: {
        hook: trigger.webhook({ body: ${body} }),
        done: step.set({ ok: "true" }),
      },
      edges: [["hook", "done"]],
    });`;
    expect(
      await problems(
        flow("z.object({ done: z.object({ ok: z.boolean() }) })", "z.object({ sku: z.string() })"),
      ),
    ).toEqual([]);
    expect(await problems(flow('{ type: "nonsense" }', "z.object({ sku: z.string() })"))).toEqual([
      expect.stringMatching(/^flows\/declared \(flow\): \/body\/output is not a JSON Schema: /),
    ]);
    expect(await problems(flow("z.object({})", '{ type: "nonsense" }'))).toEqual([
      expect.stringMatching(
        /^flows\/declared \(flow\): \/body\/nodes\/hook\/trigger\/body is not a JSON Schema: /,
      ),
    ]);
  });

  test("catches a name no expression of a flow has, such as `input` (FLW-11)", async () => {
    const source = `import { defineFlow, defineScript, step, trigger, z } from "@volvel/sdk";\n${script()}export const f = defineFlow({
      path: "flows/wrong-name",
      nodes: {
        start: trigger.manual(),
        size: step.branch({ big: "input.amount > 100" }),
        a: step.set({ x: "1" }),
      },
      edges: [["start", "size"], ["size", "a", { when: "big" }]],
    });`;
    expect(await problems(source)).toEqual([
      expect.stringMatching(/^flows\/wrong-name \(flow\): .*is not a valid expression: .*input/),
    ]);
  });

  test("refuses a flow that reads a key its step does not return, and builds it once the key is back", async () => {
    const source = (
      output: string,
    ) => `import { defineFlow, defineScript, step, trigger, z } from "@volvel/sdk";
export const quote = defineScript({ path: "inventory/quote", input: z.object({}), output: z.object({ ${output} }), async run() { return { ${output.split(":")[0]}: 1 }; } });
export const place = defineScript({ path: "inventory/place", input: z.object({}), output: z.object({}), async run() { return {}; } });
export const f = defineFlow({
  path: "flows/typed",
  nodes: {
    start: trigger.manual(),
    quote: step.script("inventory/quote", { input: "{}" }),
    place: step.script("inventory/place", { input: "{'total': steps.quote.output.total}" }),
  },
  edges: [["start", "quote"], ["quote", "place"]],
});`;
    expect(await problems(source("amount: z.number()"))).toEqual([
      expect.stringMatching(
        /^flows\/typed \(flow\): \/body\/nodes\/place\/input .*amount.*total.*\(at \d+-\d+\)$/,
      ),
    ]);
    expect(await problems(source("total: z.number()"))).toEqual([]);
  });

  describe("a step's name is a short path (decision 0009, 3)", () => {
    const flowHead = 'import { defineFlow, step, trigger } from "@volvel/sdk";\n';
    const build = (nodes: string, edges: string) =>
      problems(`${flowHead}export const f = defineFlow({
      path: "flows/short",
      nodes: { start: trigger.manual(), ${nodes} },
      edges: [${edges}],
    });`);

    test("quote.amount and steps.quote.output.amount both build, and `.?` too", async () => {
      expect(
        await build(
          `quote: step.set({ amount: "1.0" }), b: step.set({ y: "quote.amount + steps.quote.output.amount", z: "trigger.?line.orValue('none')", w: "has(quote.amount)" })`,
          '["start", "quote"], ["quote", "b"]',
        ),
      ).toEqual([]);
    });

    test("a short path to a step the flow does not have is an unknown name", async () => {
      expect(await build(`b: step.set({ y: "nothing.amount" })`, '["start", "b"]')).toEqual([
        expect.stringMatching(/\/body\/nodes\/b\/values\/y is not a valid expression: .*nothing/),
      ]);
    });

    test("a step called by a word an expression keeps is refused at its path", async () => {
      expect(await build(`list: step.set({ y: "1" })`, '["start", "list"]')).toEqual([
        'flows/short (flow): /body/nodes/list "list" is a word CEL keeps, so a step cannot be called that. Choose another name, such as "list_step".',
      ]);
    });

    test("each place reads its own names: an event filter, a start's tags, item outside a foreach", async () => {
      expect(
        await problems(`${flowHead}export const f = defineFlow({
      path: "flows/places",
      nodes: {
        start: trigger.event("orders/placed", { filter: "trigger.x == 'a'" }),
        a: step.set({ x: "item.sku" }),
      },
      edges: [["start", "a"]],
    });`),
      ).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/trigger\/filter is not a valid expression: .*trigger/),
          expect.stringMatching(/nodes\/a\/values\/x is not a valid expression: .*item/),
        ]),
      );
    });
  });

  test("catches a path used twice, an empty repository and code that does not compile", async () => {
    expect(
      await problems(`${head}${script()}export const c = defineConnection({ path: "jobs/a" });`),
    ).toEqual(["jobs/a: used by both a connection and a script. Paths must be unique."]);
    // What refers to a path used twice is not reported again: the one problem is the clash.
    expect(
      await problems(
        `import { column, defineApp, defineInterface, defineTable } from "@volvel/sdk";
export const pets = defineTable({ path: "pets", columns: { name: column.text() } });
export const app = defineApp({ path: "pets", title: "Pets", interface: "screens/pets" });
export const visits = defineTable({ path: "visits", columns: { pet: column.reference("pets") } });
export const screen = defineInterface({ path: "screens/pets", title: "Pets", pages: [{ id: "p", title: "Pets", widgets: [] }] });`,
      ),
    ).toEqual(["pets: used by both a table and an app. Paths must be unique."]);
    expect(await problems("export const nothing = 1;")).toEqual([
      "src/index.ts exports no resources. Export what you define with the SDK.",
    ]);
    expect((await problems("export const broken = ;"))[0]).toMatch(/^src\/index\.ts:1: /);
  });
});

describe("keys and titles", () => {
  const head =
    'import { column, defineSchedule, defineScript, defineTable, z } from "@volvel/sdk";\n';
  const script = (options: string) =>
    `export const submit = defineScript({ ${options} input: z.object({}), output: z.object({}), async run() { return {}; } });\n`;

  test("a repository that says neither builds as it always did, in the oldest format", async () => {
    const bundle = await buildBundle({
      directory: await repository(`${head}${script('path: "requests/submit",')}`),
    });
    expect(bundle.formatVersion).toBe(1);
    expect(Object.keys(bundle.manifests[0] ?? {}).sort()).toEqual([
      "body",
      "kind",
      "ownership",
      "path",
      "schemaVersion",
    ]);
  });

  test("a moved resource says the key it had, and the bundle is written in format 4", async () => {
    const bundle = await buildBundle({
      directory: await repository(
        `${head}${script('path: "lending/requests/file", key: "requests/submit", title: "Submit a device request",')}`,
      ),
    });
    expect(bundle.formatVersion).toBe(4);
    expect(bundle.manifests[0]).toMatchObject({
      path: "lending/requests/file",
      key: "requests/submit",
      title: "Submit a device request",
    });
    // A key that is the path is not written: it says nothing.
    const same = await buildBundle({
      directory: await repository(
        `${head}${script('path: "requests/submit", key: "requests/submit",')}`,
      ),
    });
    expect(same.formatVersion).toBe(1);
    expect(same.manifests[0]).not.toHaveProperty("key");
  });

  test("a script says the name of its tool, which then does not follow its path", async () => {
    const bundle = await buildBundle({
      directory: await repository(
        `${head}${script('path: "requests/submit", mcp: { name: "submit_device_request" },')}`,
      ),
    });
    expect(bundle.formatVersion).toBe(4);
    expect(bundle.manifests[0]?.mcp).toEqual({ name: "submit_device_request" });
    expect(
      await problems(`${head}${script('path: "requests/submit", mcp: { name: "Submit It" },')}`),
    ).toEqual([expect.stringContaining("requests/submit (script): /mcp/name must match pattern")]);
  });

  test("a reference written as text may name a resource by its key, and is built as its path", async () => {
    const source = `${head}${script('path: "lending/requests/file", key: "requests/submit", tables: ["items"],')}
export const items = defineTable({ path: "lending/items", key: "items", columns: { name: column.text() } });
export const nightly = defineSchedule({ path: "nightly", script: "requests/submit", cron: "0 2 * * *" });`;
    const built = await buildRepository({ directory: await repository(source) });
    const body = (path: string) =>
      built.bundle.manifests.find((manifest) => manifest.path === path)?.body as {
        script?: string;
        uses: { tables: string[] };
      };
    expect(body("nightly").script).toBe("lending/requests/file");
    expect(body("lending/requests/file").uses.tables).toEqual(["lending/items"]);
    expect([...built.notes].sort()).toEqual([
      'lending/requests/file (script): /body/uses/tables/0 names "items" by its key. It is at "lending/items" now.',
      'nightly (schedule): /body/script names "requests/submit" by its key. It is at "lending/requests/file" now.',
    ]);
  });
});

describe("a definition the entry file does not export", () => {
  const script = (name: string, path: string) =>
    `import { defineScript, z } from "@volvel/sdk";\nexport const ${name} = defineScript({ path: "${path}", input: z.object({}), output: z.object({}), async run() { return {}; } });\n`;

  test("is refused by name, where it would have gone missing without a word", async () => {
    expect(
      await problems(
        `${script("kept", "jobs/kept")}const forgotten = defineScript({ path: "jobs/forgotten", input: z.object({}), output: z.object({}), async run() { return {}; } });\nvoid forgotten;`,
      ),
    ).toEqual([
      expect.stringMatching(
        /^jobs\/forgotten \(script\) is defined, but src\/index\.ts does not export it/,
      ),
    ]);
  });

  test("two files exporting the same name through export * are both named", async () => {
    const dir = await repository('export * from "./a.js";\nexport * from "./b.js";\n');
    await writeFile(join(dir, "src", "a.ts"), script("submit", "requests/submit"));
    await writeFile(join(dir, "src", "b.ts"), script("submit", "returns/submit"));
    const failure = await buildBundle({ directory: dir }).catch((error) => error);
    expect(failure).toBeInstanceOf(BuildError);
    expect(
      (failure as BuildError).problems.map((problem) => problem.split(" is defined")[0]),
    ).toEqual(["requests/submit (script)", "returns/submit (script)"]);
  });

  test("the same definition exported under two names is fine", async () => {
    const dir = await repository(`${script("one", "jobs/one")}export { one as alsoOne };\n`);
    const bundle = await buildBundle({ directory: dir }).catch((error) => error);
    // Exported twice is its own mistake, caught as a path used twice or not at all: never as missing.
    if (bundle instanceof BuildError) {
      expect(bundle.problems.join("\n")).not.toContain("does not export it");
    }
  });
});

describe("resources managed in the console, as files in the repository", () => {
  const source = `
    import { defineScript, z } from "@volvel/sdk";
    export const check = defineScript({
      path: "orders/check",
      input: z.object({}),
      output: z.object({}),
      run: async () => ({}),
    });
  `;
  const yaml =
    "schemaVersion: 1\nbody:\n  description: Says hello.\n  input: {}\n  output: {}\n" +
    "  timeoutSeconds: 30\n  retries:\n    limit: 0\n    delaySeconds: 0\n    backoff: false\n" +
    "  uses:\n    connections: []\n    secrets: []\n    variables: []\n";
  const withFiles = async (files: Record<string, string>) => {
    const dir = await repository(source);
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content);
    }
    return dir;
  };
  const failing = async (files: Record<string, string>) => {
    try {
      await buildBundle({ directory: await withFiles(files) });
      return [];
    } catch (error) {
      if (error instanceof BuildError) return error.problems;
      throw error;
    }
  };

  test("a flow with a value where an expression belongs is refused by its flow, step and field", async () => {
    // Written as a file, and in code by someone who does not check the types.
    const flow = (path: string, input: string) => `
      export const ${path} = defineFlow({
        path: "flows/${path}",
        nodes: {
          start: { type: "trigger", trigger: { type: "manual" } },
          check: { type: "script", script: "orders/check", input: ${input} as never },
        },
        edges: [["start", "check"]],
      });`;
    const said = await problems(
      source.replace("{ defineScript,", "{ defineFlow, defineScript,") +
        flow("object", "{}") +
        flow("number", "5"),
    );
    expect(said.join("\n")).toContain(
      "flows/object (flow): /body/nodes/check/input must be string",
    );
    expect(said.join("\n")).toContain(
      "flows/number (flow): /body/nodes/check/input must be string",
    );
    const written = await failing({
      "platform/flows/written.flow.yaml":
        "schemaVersion: 1\nbody:\n  nodes:\n    start:\n      type: trigger\n      trigger:\n        type: manual\n" +
        "    check:\n      type: script\n      script: orders/check\n      input:\n        name: trigger.name\n" +
        "  edges:\n    - from: start\n      to: check\n",
    });
    expect(written.join("\n")).toContain(
      "flows/written (flow): /body/nodes/check/input must be string",
    );
  });

  test("a model whose test is not one is refused by its file, its field and what it may be", async () => {
    const said = await failing({
      "platform/sales/daily.model.yaml":
        "schemaVersion: 1\nbody:\n  sql: |\n    select 1 as total\n  tests:\n    - not_null: [total]\n",
    });
    expect(said).toEqual([
      'platform/sales/daily.model.yaml: sales/daily (model): /body/tests/0/type is missing: it must be one of "not_null", "unique", "accepted_values", "references", "sql"',
    ]);
  });

  test("they are built into the same bundle, marked console-managed, and run beside the code", async () => {
    const dir = await withFiles({
      "platform/orders/hello.script.yaml": yaml,
      "platform/orders/hello.script.ts":
        "export default async (input: { name: string }) => ({ hello: input.name });\n",
      "platform/orders/greeting.variable.yaml": "schemaVersion: 1\nbody:\n  default: hi\n",
    });
    const bundle = await buildBundle({ directory: dir });
    expect(bundle.formatVersion).toBe(3);
    expect(bundle.manifests.map((m) => `${m.kind} ${m.path} ${m.ownership}`)).toEqual([
      "variable orders/greeting ui",
      "script orders/check code",
      "script orders/hello ui",
    ]);
    expect(bundle.digest).toBe(bundleDigest(bundle));

    const file = join(dir, "bundle.mjs");
    await writeFile(file, bundle.code);
    const module = await import(file);
    expect(await module.ui_script_orders_shello.execute({ name: "ada" })).toEqual({ hello: "ada" });
    expect(typeof module.check.execute).toBe("function");

    // Without the folder the same repository is still written in the old format.
    expect((await buildBundle({ directory: await repository(source) })).formatVersion).toBe(1);
  });

  test("a data source says which database it is: mysql and sqlserver are taken, another is refused naming the three (#587)", async () => {
    const dir = await withFiles({
      "platform/vetsupply.data_source.yaml": "schemaVersion: 1\nbody:\n  connector: mysql\n",
      "platform/ledger.data_source.yaml": "schemaVersion: 1\nbody:\n  connector: sqlserver\n",
    });
    const bundle = await buildBundle({ directory: dir });
    expect(
      bundle.manifests
        .filter((m) => m.kind === "data_source")
        .map((m) => [m.path, m.body.connector]),
    ).toEqual([
      ["ledger", "sqlserver"],
      ["vetsupply", "mysql"],
    ]);
    const refused = await failing({
      "platform/vetsupply.data_source.yaml": "schemaVersion: 1\nbody:\n  connector: oracle\n",
    });
    expect(JSON.stringify(refused)).toContain(
      'must be one of \\"postgres\\", \\"mysql\\", \\"sqlserver\\"',
    );
  });

  test("files are read wherever the repository keeps them, and say where each is when that is not the console's folder", async () => {
    const dir = await withFiles({
      "volvel.yaml": "roots: [src]\n",
      // Beside the feature it belongs to. Its path is where it is, under the root.
      "src/lending/greeting.variable.yaml":
        "title: Greeting\nschemaVersion: 1\nbody:\n  default: hi\n",
      // Kept somewhere that gives no path: it says its own.
      "ops/limits.variable.yaml": 'path: lending/limit\nschemaVersion: 1\nbody:\n  default: "5"\n',
      "platform/orders/size.variable.yaml": 'schemaVersion: 1\nbody:\n  default: "9"\n',
      // Not resources: a test, a kind there is not, and whatever a dependency ships.
      "src/lending/greeting.test.ts": "export {};\n",
      "src/lending/notes.memo.yaml": "anything: goes\n",
      "node_modules/dep/broken.variable.yaml": "not: [valid",
    });
    const bundle = await buildBundle({ directory: dir });
    expect(
      bundle.manifests
        .filter((one) => one.ownership === "ui")
        .map((one) => [one.path, one.title ?? null, one.source?.file ?? null]),
    ).toEqual([
      ["lending/greeting", "Greeting", "src/lending/greeting.variable.yaml"],
      ["lending/limit", null, "ops/limits.variable.yaml"],
      ["orders/size", null, null],
    ]);
    // It carries what only format 4 can: where a file is, and a title.
    expect(bundle.formatVersion).toBe(4);
  });

  test("a path defined in the code and in a file is refused, as is anything wrong with a file", async () => {
    expect(
      await failing({
        "platform/orders/check.script.yaml": yaml,
        "platform/orders/check.script.ts": "export default async () => ({});\n",
      }),
    ).toEqual([
      "orders/check is defined in src/index.ts and again in platform/orders/check.script.yaml. Keep one. A resource taken over in the console is removed from the code.",
    ]);
    expect(await failing({ "platform/orders/hello.script.yaml": yaml })).toEqual([
      "platform/orders/hello.script.yaml: needs its source beside it, as platform/orders/hello.script.ts.",
    ]);
    expect(
      await failing({
        "platform/orders/hello.script.yaml": yaml,
        "platform/orders/hello.script.ts":
          'import { readFileSync } from "../../src/index.ts";\nexport default async () => readFileSync;\n',
      }),
    ).toEqual([
      expect.stringMatching(
        /^platform\/orders\/hello\.script\.ts:1: Code written in the console may import only/,
      ),
    ]);
    // A body that is not valid for its kind is caught with the rest of the bundle.
    expect(
      (
        await failing({
          "platform/orders/hello.script.yaml": yaml.replace(
            "timeoutSeconds: 30",
            "timeoutSeconds: 0",
          ),
          "platform/orders/hello.script.ts": "export default async () => ({});\n",
        })
      ).join("\n"),
    ).toContain("timeoutSeconds");
  });
});

describe("models", () => {
  const source = `
    import { column, defineModel, defineTable } from "@volvel/sdk";
    export const orders = defineTable({
      path: "orders",
      columns: { amount: column.number(), region: column.text() },
    });
    export const byRegion = defineModel({
      path: "sales/by-region",
      sql: "select region, sum(amount) as total from orders group by region",
    });
  `;
  const build = async (files: Record<string, string>, code = source) => {
    const dir = await repository(code);
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content);
    }
    try {
      return { bundle: await buildBundle({ directory: dir }), problems: [] };
    } catch (error) {
      if (error instanceof BuildError) return { bundle: undefined, problems: error.problems };
      throw error;
    }
  };

  test("a model in a file and one in code build together, after the tables they read", async () => {
    const { bundle, problems } = await build({
      "platform/sales/weekly.model.yaml":
        'schemaVersion: 1\nbody:\n  sql: |\n    select region, total from "sales/by-region"\n',
    });
    expect(problems).toEqual([]);
    expect(bundle?.manifests.map((m) => `${m.kind} ${m.path} ${m.ownership}`)).toEqual([
      "table orders code",
      "model sales/by-region code",
      "model sales/weekly ui",
    ]);
  });

  test("a folder's file builds beside its models, and the same refusals as the deploy's (decision 0031)", async () => {
    const folder = "title: Sales\nschemaVersion: 1\nbody:\n  description: What each region sold.\n";
    const { bundle, problems } = await build({ "platform/sales/folder.yaml": folder });
    expect(problems).toEqual([]);
    expect(bundle?.manifests.map((m) => `${m.kind} ${m.path} ${m.ownership}`)).toEqual([
      "table orders code",
      "model sales/by-region code",
      "folder sales/folder ui",
    ]);
    expect(bundle?.manifests.at(-1)).toMatchObject({
      title: "Sales",
      body: { description: "What each region sold." },
    });
    // A folder with nothing in it: refused, saying what to do.
    expect((await build({ "platform/lab/folder.yaml": folder })).problems).toEqual([
      "lab has a folder.yaml and nothing in it. Add something to the folder, or remove the file.",
    ]);
    // Anything but a description, an icon and an order: refused, in the words of the kind's schema.
    expect(
      (
        await build({
          "platform/sales/folder.yaml": `${folder}  schedule: daily\n`,
        })
      ).problems,
    ).toEqual([
      "platform/sales/folder.yaml: sales/folder (folder): /body must NOT have additional properties (schedule)",
    ]);
    // Named as other kinds are: refused, naming the file it is to be.
    expect((await build({ "platform/sales.folder.yaml": folder })).problems).toEqual([
      "platform/sales.folder.yaml: a folder's file is platform/sales/folder.yaml, in the folder it names.",
    ]);
    // Another kind at a folder file's path: refused, saying why.
    expect(
      (
        await build({
          "platform/sales/folder.model.yaml":
            'schemaVersion: 1\nbody:\n  sql: |\n    select region from "sales/by-region"\n',
        })
      ).problems,
    ).toEqual([
      "platform/sales/folder.model.yaml: sales/folder (model): sales/folder is the path of a folder's file. Give the model another name.",
    ]);
  });

  test("a pipeline.yaml builds as the folder's file for one minor release, with a warning (decision 0031)", async () => {
    const pipeline = "schemaVersion: 1\nbody:\n  description: What each region sold.\n";
    const dir = await repository(source);
    await mkdir(join(dir, "platform/sales"), { recursive: true });
    await writeFile(join(dir, "platform/sales/pipeline.yaml"), pipeline);
    const built = await buildRepository({ directory: dir });
    expect(built.bundle.manifests.at(-1)).toMatchObject({
      kind: "folder",
      path: "sales/folder",
      body: { description: "What each region sold." },
    });
    expect(built.warnings).toContain(
      "platform/sales/pipeline.yaml is now platform/sales/folder.yaml. Run volvel upgrade to rename it.",
    );
    // Both files in one folder: refused.
    await writeFile(join(dir, "platform/sales/folder.yaml"), pipeline);
    await expect(buildRepository({ directory: dir })).rejects.toMatchObject({
      problems: [
        "platform/sales/pipeline.yaml: platform/sales has a folder.yaml too. Keep folder.yaml, which replaces pipeline.yaml, and remove pipeline.yaml.",
      ],
    });
  });

  test("upgrade renames each pipeline.yaml to folder.yaml and says how many; --dry-run lists them (decision 0031)", async () => {
    const pipeline = "# Ours\nschemaVersion: 1\nbody:\n  description: What each region sold.\n";
    const dir = await repository(source);
    for (const name of [
      "platform/sales/pipeline.yaml",
      "ci/pipeline.yaml",
      "platform/pipeline.yaml",
    ]) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), pipeline);
    }
    const said = async (args: string[]) => {
      const out: string[] = [];
      const io = { out: (line: string) => out.push(line), err: () => {}, env: {} };
      expect(await run(["upgrade", ...args, "--dir", dir], io as never)).toBe(0);
      return out.join("\n");
    };
    const dry = await said(["--dry-run"]);
    expect(dry).toContain(
      "1 pipeline.yaml file would be renamed to folder.yaml (nothing was changed):",
    );
    expect(dry).toContain("  platform/sales/pipeline.yaml");
    // Outside every root, or at the top of one, it is not a folder's file: left alone.
    expect(dry).not.toContain("ci/pipeline.yaml");
    expect(readFileSync(join(dir, "platform/sales/pipeline.yaml"), "utf8")).toBe(pipeline);

    expect(await said([])).toContain("Renamed 1 pipeline.yaml file to folder.yaml:");
    expect(readFileSync(join(dir, "platform/sales/folder.yaml"), "utf8")).toBe(pipeline);
    expect(readFileSync(join(dir, "ci/pipeline.yaml"), "utf8")).toBe(pipeline);
    await rm(join(dir, "platform/pipeline.yaml"));
    const built = await buildRepository({ directory: dir });
    expect(built.warnings.filter((one) => one.includes("pipeline.yaml"))).toEqual([]);
    expect(built.bundle.manifests.at(-1)).toMatchObject({ kind: "folder", path: "sales/folder" });

    // With a folder.yaml beside it already, it is listed and left as it is.
    await writeFile(join(dir, "platform/sales/pipeline.yaml"), pipeline);
    const both = await said([]);
    expect(both).toContain(
      "1 pipeline.yaml file not renamed, because a folder.yaml is beside each.",
    );
    expect(readFileSync(join(dir, "platform/sales/pipeline.yaml"), "utf8")).toBe(pipeline);
  });

  test("upgrade moves a docs folder's folder.yaml from the resource folder to beside its pages, as the console writes it now (#846)", async () => {
    const dir = await repository(source);
    const folder = "# Ours\ntitle: Guide\nschemaVersion: 1\nbody:\n  order: [b, a]\n";
    const files: Record<string, string> = {
      "platform/guide.app.yaml": "schemaVersion: 1\nbody:\n  title: Guide\n  docs: guide\n",
      "platform/docs/guide/index.md": "Start here.\n",
      "platform/docs/guide/a.md": "---\ntitle: Alpha\n---\n\nA.\n",
      "platform/docs/guide/b.md": "---\ntitle: Beta\n---\n\nB.\n",
      "platform/guide/folder.yaml": folder,
      // A folder that holds more than pages keeps its file in the resource folder.
      "platform/stock/limit.variable.yaml": 'schemaVersion: 1\nbody:\n  default: "5"\n',
      "platform/stock/folder.yaml": "title: Stock\nschemaVersion: 1\nbody: {}\n",
    };
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), text);
    }
    const said = async (args: string[]) => {
      const out: string[] = [];
      const io = { out: (line: string) => out.push(line), err: () => {}, env: {} };
      expect(await run(["upgrade", ...args, "--dir", dir], io as never)).toBe(0);
      return out.join("\n");
    };
    const dry = await said(["--dry-run"]);
    expect(dry).toContain(
      "The folder.yaml of 1 docs folder would move beside its pages (nothing was changed):",
    );
    expect(dry).toContain("  platform/guide/folder.yaml -> platform/docs/guide/folder.yaml");
    expect(readFileSync(join(dir, "platform/guide/folder.yaml"), "utf8")).toBe(folder);

    expect(await said([])).toContain("Moved the folder.yaml of 1 docs folder beside its pages:");
    // The same bytes, comments and all, beside its pages.
    expect(readFileSync(join(dir, "platform/docs/guide/folder.yaml"), "utf8")).toBe(folder);
    expect(existsSync(join(dir, "platform/guide/folder.yaml"))).toBe(false);
    expect(existsSync(join(dir, "platform/stock/folder.yaml"))).toBe(true);
    const built = await buildRepository({ directory: dir });
    const guide = built.bundle.manifests.find((one) => one.path === "guide/folder");
    expect(guide).toMatchObject({ kind: "folder", body: { order: ["b", "a"] } });
    // Where the console writes it: the console's to write back there.
    expect(guide?.source).toBeUndefined();
    expect(await said([])).toContain("Nothing to upgrade");
  });

  test("upgrade moves each docs folder's index.md frontmatter into its folder.yaml and says how many; the build warns until it has (decision 0031)", async () => {
    const dir = await repository(source);
    const files: Record<string, string> = {
      "platform/handbook.app.yaml":
        "schemaVersion: 1\nbody:\n  title: Handbook\n  docs: handbook\n",
      "platform/docs/handbook/index.md":
        "---\ntitle: Handbook\ndescription: How we work.\npages:\n  - desk\n---\n\nStart here.\n",
      "platform/docs/handbook/desk/index.md":
        "---\ntitle: Welcome to the desk\nicon: clipboard-list\ntype: how-to\npages: [b, a]\n---\n\nThe desk.\n",
      "platform/docs/handbook/desk/folder.yaml":
        "# Ours\ntitle: Front desk\nschemaVersion: 1\nbody: {}\n",
      "platform/docs/handbook/desk/a.md": "---\ntitle: Alpha\n---\n\nA.\n",
      "platform/docs/handbook/desk/b.md": "---\ntitle: Beta\n---\n\nB.\n",
    };
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), text);
    }
    const before = await buildRepository({ directory: dir });
    expect(before.warnings).toContain(
      "handbook/index (doc): handbook/index.md says pages:. Folder order is now in handbook/folder.yaml. Run volvel upgrade to move it.",
    );
    expect(before.warnings).toContain(
      "handbook/desk/index (doc): handbook/desk/index.md says icon:. A folder's icon is now in handbook/desk/folder.yaml. Run volvel upgrade to move it.",
    );
    const said = async (args: string[]) => {
      const out: string[] = [];
      const io = { out: (line: string) => out.push(line), err: () => {}, env: {} };
      expect(await run(["upgrade", ...args, "--dir", dir], io as never)).toBe(0);
      return out.join("\n");
    };
    const dry = await said(["--dry-run"]);
    expect(dry).toContain(
      "The title, description, icon and order of 2 docs folders would move from index.md into folder.yaml (nothing was changed):",
    );
    expect(readFileSync(join(dir, "platform/docs/handbook/index.md"), "utf8")).toBe(
      files["platform/docs/handbook/index.md"],
    );
    expect(await said([])).toContain(
      "Moved the title, description, icon and order of 2 docs folders from index.md into folder.yaml:",
    );
    expect(readFileSync(join(dir, "platform/docs/handbook/folder.yaml"), "utf8")).toBe(
      "title: Handbook\nschemaVersion: 1\nbody:\n  description: How we work.\n  order:\n    - desk\n",
    );
    expect(readFileSync(join(dir, "platform/docs/handbook/index.md"), "utf8")).toBe(
      "Start here.\n",
    );
    // A folder.yaml that was there keeps what it said, and its comment. The page keeps its own
    // title, which is not the folder's.
    expect(readFileSync(join(dir, "platform/docs/handbook/desk/folder.yaml"), "utf8")).toBe(
      "# Ours\ntitle: Front desk\nschemaVersion: 1\nbody:\n  icon: clipboard-list\n  order:\n    - b\n    - a\n",
    );
    expect(readFileSync(join(dir, "platform/docs/handbook/desk/index.md"), "utf8")).toBe(
      "---\ntitle: Welcome to the desk\ntype: how-to\n---\n\nThe desk.\n",
    );
    const after = await buildRepository({ directory: dir });
    expect(after.warnings.filter((one) => one.includes("index.md says"))).toEqual([]);
    expect(
      after.bundle.manifests.filter((one) => one.kind === "folder").map((one) => one.path),
    ).toEqual(expect.arrayContaining(["handbook/folder", "handbook/desk/folder"]));
    expect(await said([])).toContain("Nothing to upgrade");
  });

  test("a problem in a model's file is said on its line, and one in code on its SQL's line", async () => {
    const { problems } = await build(
      {
        "platform/sales/weekly.model.yaml":
          "# What each region sold.\nschemaVersion: 1\nbody:\n  writeMode: merge\n  sql: |\n    select region,\n      total\n    from sales_by_region\n",
        "platform/sales/flat.model.yaml": "schemaVersion: 1\nbody:\n  sql: select 1 as one\n",
      },
      source.replace("from orders", "from ordrs"),
    );
    expect(problems).toEqual([
      "platform/sales/flat.model.yaml:3: Write the SQL as a block, `sql: |`, with the SQL on the lines below it, so that a problem in it is reported on its line.",
    ]);
    const second = await build(
      {
        "platform/sales/weekly.model.yaml":
          "# What each region sold.\nschemaVersion: 1\nbody:\n  writeMode: merge\n  sql: |\n    select region,\n      total\n    from sales_by_region\n",
      },
      source.replace("from orders", "from ordrs"),
    );
    expect(second.problems).toEqual([
      'sales/by-region (model): /body/sql line 1, column 42 of the SQL: There is no table "ordrs" in this repository, and no model builds one. Did you mean "orders"? A table made in the console is in the repository once `volvel pull` has written it. A table is named by its path, in double quotes when it has a "/" or a "-".',
      "platform/sales/weekly.model.yaml:4: A merge needs a key: the columns that say which row a row of the SELECT is, as `mergeKey: [day, region]`.",
      'platform/sales/weekly.model.yaml:8:10: There is no table "sales_by_region" in this repository, and no model builds one. Did you mean "sales/by-region"? A table made in the console is in the repository once `volvel pull` has written it. A table is named by its path, in double quotes when it has a "/" or a "-".',
    ]);
  });

  test("a code model in code and one kept as files build with the output their code declares (decision 0017)", async () => {
    const code = `${source}
    import { z } from "@volvel/sdk";
    export const feed = defineModel({
      path: "shop/feed",
      output: z.object({ order_no: z.int(), amount: z.number(), placed: z.date() }),
      reads: [orders],
      writeMode: "merge",
      mergeKey: ["order_no"],
      async *run() { yield { order_no: 1, amount: 2, placed: new Date() }; },
    });
  `;
    const { bundle, problems } = await build(
      {
        "platform/shop/returns.model.yaml":
          "schemaVersion: 1\nbody:\n  language: typescript\n  reads:\n    - shop/feed\n  tests:\n    - type: not_null\n      column: order_no\n",
        "platform/shop/returns.model.ts":
          'import { z } from "@volvel/sdk";\nexport const output = z.object({ order_no: z.int(), reason: z.string() });\nexport default async function* () {}\n',
      },
      code,
    );
    expect(problems).toEqual([]);
    const feed = bundle?.manifests.find((one) => one.path === "shop/feed");
    expect(feed?.body).toMatchObject({
      language: "typescript",
      entry: "feed",
      reads: ["orders"],
      output: {
        "x-order": ["order_no", "amount", "placed"],
        properties: { placed: { type: "string", format: "date-time" } },
      },
    });
    const returns = bundle?.manifests.find((one) => one.path === "shop/returns");
    expect(returns?.body).toMatchObject({
      language: "typescript",
      schemaSource: "code",
      output: { "x-order": ["order_no", "reason"] },
    });
    // Each is a node of the graph that reads what it declares.
    expect(bundle?.code).toContain("ui_model_shop_sreturns");
  });

  test("a code model's problems are said on their lines, in code and in its file", async () => {
    const code = `${source}
    import { z } from "@volvel/sdk";
    export const feed = defineModel({
      path: "shop/feed",
      output: z.object({ order_no: z.int(), payload: z.unknown() }),
      reads: [orders],
      run: () => [],
    });
  `;
    const { problems } = await build(
      {
        "platform/shop/returns.model.yaml":
          "schemaVersion: 1\nbody:\n  language: typescript\n  sql: |\n    select 1 as x\n",
        "platform/shop/returns.model.ts":
          'import { z } from "@volvel/sdk";\nexport const output = z.object({ x: z.int() });\nexport default () => [];\n',
        "platform/shop/plain.model.yaml":
          "schemaVersion: 1\nbody:\n  reads:\n    - orders\n  sql: |\n    select 1 as x\n",
        "platform/shop/bare.model.yaml": "schemaVersion: 1\nbody:\n  language: typescript\n",
        "platform/shop/bare.model.ts": "export default () => [];\n",
      },
      code,
    );
    expect(problems).toEqual([
      "platform/shop/bare.model.ts:1: exports no `output`. A code model's code exports `output`, a z.object of one row: its fields are the table's columns.",
    ]);
    const second = await build(
      {
        "platform/shop/returns.model.yaml":
          "schemaVersion: 1\nbody:\n  language: typescript\n  sql: |\n    select 1 as x\n",
        "platform/shop/returns.model.ts":
          'import { z } from "@volvel/sdk";\nexport const output = z.object({ x: z.int() });\nexport default () => [];\n',
        "platform/shop/plain.model.yaml":
          "schemaVersion: 1\nbody:\n  reads:\n    - orders\n  sql: |\n    select 1 as x\n",
      },
      code,
    );
    expect(second.problems).toEqual([
      "shop/feed (model): /body/output/properties/payload: `payload` declares no type a column can hold. Declare it as a number, a string, a boolean, z.iso.datetime(), z.iso.date(), z.uuid(), an object or an array.",
      "platform/shop/plain.model.yaml:3: `reads` is only a code model's (`language: typescript`). A SQL model's inputs and columns are its SELECT's: take `reads` out.",
      "platform/shop/returns.model.yaml:4: A code model's rows come from its code, so it has no `sql`. Take `sql` out, or take `language: typescript` out to make it a SQL model.",
    ]);
  });
});

describe("a repository with documentation", () => {
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  );
  const source = `
    import { defineApp, defineBinding } from "@volvel/sdk";
    export const help = defineApp({ path: "help", title: "Handbook", docs: "handbook" });
    export const open = defineBinding({
      path: "bindings/help",
      role: "portal_user",
      principal: { type: "anonymous" },
      resource: help,
    });
  `;
  const withPages = async (pages: Record<string, string | Buffer>, config?: string) => {
    const dir = await repository(source);
    if (config !== undefined) await writeFile(join(dir, "volvel.yaml"), config);
    for (const [name, content] of Object.entries(pages)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content);
    }
    return dir;
  };

  test("reads its pages from the folder of pages, as they are, and its pictures as the app's files", async () => {
    const home =
      "---\ntitle: Handbook\n---\n\nSee [refunds](support/refunds).\n\n![The till](img/till.png)\n";
    const refunds = "---\ntitle: Refund an order\ntopic: support-refunds\n---\n\nAsk first.\n";
    const directory = await withPages({
      "platform/docs/handbook/index.md": home,
      "platform/docs/handbook/support/refunds.md": refunds,
      "platform/docs/handbook/img/till.png": PNG,
      // Not a page: it is in no folder of pages.
      "README.md": "# Read me\n\n[broken](nowhere)\n",
    });
    const built = await buildRepository({ directory });
    const docs = built.bundle.manifests.filter((manifest) => manifest.kind === "doc");
    expect(docs.map((doc) => [doc.path, doc.title, doc.ownership])).toEqual([
      ["handbook/index", "Handbook", "ui"],
      ["handbook/support/refunds", "Refund an order", "ui"],
    ]);
    expect(docs[0]?.body).toEqual({ source: home });
    expect(built.bundle.manifests.map((manifest) => manifest.kind)).toEqual([
      "doc",
      "doc",
      "app",
      "binding",
    ]);
    expect(built.bundle.assets).toEqual([
      {
        app: "help",
        path: "img/till.png",
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        size: PNG.length,
        contentType: "image/png",
      },
    ]);
    expect(built.files.get(built.bundle.assets?.[0]?.sha256 as string)).toEqual(PNG);
  });

  test("an app defined in a YAML file has the pictures beside its pages as its files", async () => {
    const directory = await repository("export {};");
    const files: Record<string, string | Buffer> = {
      "platform/help.app.yaml": "schemaVersion: 1\nbody:\n  title: Handbook\n  docs: handbook\n",
      "platform/docs/handbook/index.md": "---\ntitle: Handbook\n---\n\n![The till](img/till.png)\n",
      "platform/docs/handbook/img/till.png": PNG,
    };
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(directory, name)), { recursive: true });
      await writeFile(join(directory, name), content);
    }
    const built = await buildRepository({ directory });
    expect(built.bundle.manifests.map((one) => `${one.kind} ${one.path} ${one.ownership}`)).toEqual(
      ["doc handbook/index ui", "app help ui"],
    );
    expect(built.bundle.assets?.map((asset) => [asset.app, asset.path])).toEqual([
      ["help", "img/till.png"],
    ]);
    expect(built.files.get(built.bundle.assets?.[0]?.sha256 as string)).toEqual(PNG);
  });

  test("pages with types and subjects build, and what could be better is said as warnings, never as a refusal", async () => {
    const directory = await withPages({
      "platform/docs/handbook/index.md": "---\ntitle: Handbook\n---\n\nHello.\n",
      "platform/docs/handbook/how/index.md": "---\ntitle: How\ntype: how-to\n---\n",
      "platform/docs/handbook/how/refund.md":
        "---\ntitle: Refund an order\nsubjects: [refunds]\nmoved_from: [old/refund]\n---\n\nJust words.\n",
    });
    const built = await buildRepository({ directory });
    expect(built.warnings.join("\n")).toContain("handbook/how/refund (doc)");
    expect(built.warnings.join("\n")).toContain("no numbered steps");
    expect(built.warnings.join("\n")).toContain('subject "refunds"');
  });

  test("a site that uses none of it has no warnings", async () => {
    const directory = await withPages({
      "platform/docs/handbook/index.md": "---\ntitle: Handbook\n---\n\nHello.\n",
    });
    expect((await buildRepository({ directory })).warnings).toEqual([]);
  });

  test("reads them from the folders a repository names, and from nowhere else", async () => {
    const directory = await withPages(
      {
        "docs/handbook/index.md": "---\ntitle: Handbook\n---\n",
        "platform/docs/handbook/ignored.md": "---\ntitle: Not read\n---\n",
      },
      "docs: [docs]\n",
    );
    const built = await buildRepository({ directory });
    expect(
      built.bundle.manifests.filter((manifest) => manifest.kind === "doc").map((doc) => doc.path),
    ).toEqual(["handbook/index"]);
  });

  test("does not build when a page does not read or a link leads nowhere", async () => {
    const directory = await withPages({
      "platform/docs/handbook/index.md": "---\ntitle: Handbook\n---\n\n[gone](missing)\n\n::nope\n",
      "platform/docs/handbook/Bad Name.md": "---\ntitle: Bad\n---\n",
    });
    await expect(buildRepository({ directory })).rejects.toMatchObject({
      problems: [
        "platform/docs/handbook/Bad Name.md: a page's name and its folders are written in lowercase letters, digits, hyphens and underscores. Rename the file: nothing renames it for you.",
      ],
    });
    await rm(join(directory, "platform/docs/handbook/Bad Name.md"));
    await expect(buildRepository({ directory })).rejects.toMatchObject({
      problems: [
        'platform/docs/handbook/index.md: handbook/index (doc): line 5: The link to "missing" leads nowhere: there is no page at missing.',
        expect.stringContaining(
          'handbook/index (doc): line 7: There is no component named "nope".',
        ),
      ],
    });
  });
});

describe("a widget in a repository", () => {
  const widget = (extra = "") => `import { defineWidget } from "@volvel/sdk";
export const goal = defineWidget({
  type: "x/goal", version: "1.0.0", title: "Goal", description: "Progress toward a target",
  category: "understand", icon: "target", surfaces: ["app"],
  data: { value: { shape: "summary" } },
  config: { type: "object", properties: { target: { type: "number", "x-volvel": { tab: "display", control: "number", label: "Target" } } } },
  events: {}, layout: { min: { w: 2, h: 2 }, default: { w: 3, h: 3 } },
  entry: "widgets/goal/view.tsx",${extra}
});`;

  test("is built as a widget manifest owned by the code, when its view is there", async () => {
    const dir = await repository(widget());
    await mkdir(join(dir, "widgets", "goal"), { recursive: true });
    await writeFile(join(dir, "widgets", "goal", "view.tsx"), "export {};");
    const bundle = await buildBundle({ directory: dir });
    expect(bundle.manifests.map((m) => `${m.kind} ${m.path} ${m.ownership}`)).toEqual([
      "widget x/goal code",
    ]);
  });

  const view = `import { createFrame } from "@volvel/widget-frame";
import { useWidgetProps } from "@volvel/widget-frame/react";
import { createRoot } from "react-dom/client";
const frame = createFrame({ events: [] });
function View() { const props = useWidgetProps(frame); return <p>{props ? "ready" : "waiting"}</p>; }
const root = document.getElementById("root");
if (root) createRoot(root).render(<View />);
`;

  /** A repository whose widget has the given view, and React and the frame package to build it with. */
  async function withView(source: string) {
    const dir = await repository(widget());
    await mkdir(join(dir, "widgets", "goal"), { recursive: true });
    await writeFile(join(dir, "widgets", "goal", "view.tsx"), source);
    const frameDir = fileURLToPath(new URL("../../widget-frame", import.meta.url));
    await symlink(frameDir, join(dir, "node_modules", "@volvel", "widget-frame"));
    for (const name of ["react", "react-dom"]) {
      await symlink(join(frameDir, "node_modules", name), join(dir, "node_modules", name));
    }
    return dir;
  }

  test("its view is built into one script and a frame page, carried like an app's files", async () => {
    const dir = await withView(view);
    const built = await buildRepository({ directory: dir });
    const files = (built.bundle.assets ?? []).filter((asset) => asset.app === "x/goal");
    expect(files.map((file) => file.path).sort()).toEqual([
      "frame.html",
      expect.stringMatching(/^view-[0-9a-f]{8}\.js$/),
    ]);
    expect(built.bundle.formatVersion).toBeGreaterThanOrEqual(2);
    const script = files.find((file) => file.path.endsWith(".js"));
    const page = files.find((file) => file.path === "frame.html");
    const text = built.files.get(script?.sha256 ?? "")?.toString() ?? "";
    // React and the frame package are inside it: nothing is fetched when it runs.
    expect(text.length).toBeGreaterThan(50_000);
    expect(text).not.toMatch(/\bimport\s*\(/);
    expect(built.files.get(page?.sha256 ?? "")?.toString()).toContain(`src="./${script?.path}"`);
    for (const file of files) {
      expect(built.files.get(file.sha256)?.length).toBe(file.size);
    }
  });

  test("is refused when its view loads a module from the network, with the error", async () => {
    const dir = await withView(`import x from "https://cdn.example.com/x.js";\nconsole.log(x);`);
    await expect(buildRepository({ directory: dir })).rejects.toMatchObject({
      problems: [expect.stringContaining("x/goal (widget): ")],
    });
    await expect(buildRepository({ directory: dir })).rejects.toThrow(/loaded from the network/);
  });

  test("is refused when its view loads code as it runs", async () => {
    const dir = await withView(
      `const name = String(Math.random());\nimport(name).then(console.log);`,
    );
    await expect(buildRepository({ directory: dir })).rejects.toThrow(/loads code when it runs/);
    const local = await withView(`import("./other.js").then(console.log);`);
    await writeFile(join(local, "widgets", "goal", "other.js"), "export default 1;");
    await expect(buildRepository({ directory: local })).rejects.toThrow(/loads code when it runs/);
  });

  test("is refused when its view builds to more than the limit, saying how large", async () => {
    const big = JSON.stringify("x".repeat(600 * 1024));
    const dir = await withView(`console.log(${big});`);
    await expect(buildRepository({ directory: dir })).rejects.toThrow(
      /builds to 6\d\d KB, and a widget's script is at most 512 KB/,
    );
  });

  test("is refused when its view does not build, with the compiler's error", async () => {
    const dir = await withView("const = ;");
    await expect(buildRepository({ directory: dir })).rejects.toThrow(
      /x\/goal \(widget\): .*view\.tsx:1: /,
    );
  });

  test("is refused when its view is not in the repository, naming the file", async () => {
    expect(await problems(widget())).toEqual([
      'x/goal (widget): the view "widgets/goal/view.tsx" is not a file in this repository.',
    ]);
  });

  test("is refused by the definition's own checks, before anything is built", async () => {
    expect(await problems(widget().replace('"x/goal"', '"acme/goal"'))).toEqual([
      expect.stringContaining('a widget of your own is "x/<name>"'),
    ]);
  });
});

describe("an approval's outcomes in a repository", () => {
  const source = `
    import { defineScript, z } from "@volvel/sdk";
    export const check = defineScript({
      path: "orders/check",
      input: z.object({}),
      output: z.object({}),
      run: async () => ({}),
    });
  `;
  const flowYaml = (edges: string) =>
    [
      "schemaVersion: 1",
      "body:",
      "  nodes:",
      "    start:",
      "      type: trigger",
      "      trigger:",
      "        type: manual",
      "    ask:",
      "      type: approval",
      "      title: Approve",
      "    yes:",
      "      type: set",
      "      values:",
      "        a: '1'",
      "    no:",
      "      type: set",
      "      values:",
      "        a: '2'",
      "  edges:",
      edges,
      "",
    ].join("\n");
  const OLD_EDGES = [
    "    - from: start",
    "      to: ask",
    "    # The way it goes on.",
    "    - from: ask",
    "      to: yes",
    "    - from: ask",
    "      to: no",
    "      error: true",
  ].join("\n");
  const file = "platform/orders/ask.flow.yaml";
  const withFlow = async (text: string, more: Record<string, string> = {}) => {
    const dir = await repository(source);
    for (const [name, content] of Object.entries({ [file]: text, ...more })) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content);
    }
    return dir;
  };
  const io = () => {
    const out: string[] = [];
    return { out, io: { out: (line: string) => out.push(line), err: () => {}, env: {} } };
  };

  test("a flow file with an edge that names no outcome is refused, with its path and the three words", async () => {
    const dir = await withFlow(flowYaml(OLD_EDGES));
    const found = await buildBundle({ directory: dir }).catch((error) => error);
    expect(found).toBeInstanceOf(BuildError);
    expect((found as BuildError).problems.join("\n")).toContain(
      'an edge leaving the approval "ask" must say which outcome: approved, refused, timed_out',
    );
    expect((found as BuildError).problems.join("\n")).toContain("/body/edges/1/output");
  });

  test("upgrade --dry-run lists what it would change and writes nothing; upgrade rewrites it, and it builds", async () => {
    const dir = await withFlow(flowYaml(OLD_EDGES));
    const dry = io();
    expect(await run(["upgrade", "--dry-run", "--dir", dir], dry.io as never)).toBe(0);
    expect(dry.out.join("\n")).toContain("would be rewritten");
    expect(dry.out.join("\n")).toContain(file);
    expect(readFileSync(join(dir, file), "utf8")).toBe(flowYaml(OLD_EDGES));

    const done = io();
    expect(await run(["upgrade", "--dir", dir], done.io as never)).toBe(0);
    expect(done.out.join("\n")).toContain(`Rewrote 1 flow file`);
    const text = readFileSync(join(dir, file), "utf8");
    expect(text).toContain("# The way it goes on.");
    const bundle = await buildBundle({ directory: dir });
    const edges = (bundle.manifests.find((one) => one.path === "orders/ask")?.body.edges ??
      []) as object[];
    expect(edges).toEqual([
      { from: "start", to: "ask" },
      { from: "ask", to: "yes", output: "approved" },
      { from: "ask", to: "no", output: "refused" },
      { from: "ask", to: "no", output: "timed_out" },
    ]);

    // Run again, it has nothing to do.
    const again = io();
    expect(await run(["upgrade", "--dir", dir], again.io as never)).toBe(0);
    expect(again.out.join("\n")).toContain("Nothing to upgrade");
  });

  test("a flow written in code is listed by file and line, and not rewritten", async () => {
    const code = [
      'import { defineFlow, step, trigger } from "@volvel/sdk";',
      "export const ask = defineFlow({",
      '  path: "orders/in-code",',
      "  nodes: {",
      "    start: trigger.manual(),",
      '    ask: step.approval("Approve"),',
      '    yes: step.set({ a: "1" }),',
      '    no: step.set({ a: "2" }),',
      "  },",
      "  edges: [",
      '    ["start", "ask"],',
      '    ["ask", "yes"],',
      '    ["ask", "no", { error: true }],',
      "  ],",
      "});",
      "",
    ].join("\n");
    const dir = await repository(source);
    await writeFile(join(dir, "src", "flows.ts"), code);
    const result = io();
    expect(await run(["upgrade", "--dir", dir], result.io as never)).toBe(0);
    const said = result.out.join("\n");
    expect(said).toContain('src/flows.ts:12  ["ask", "yes"]');
    expect(said).toContain('{ when: "approved" }');
    expect(said).toContain('{ when: "refused" }');
    expect(said).toContain('{ when: "timed_out" }');
    expect(readFileSync(join(dir, "src", "flows.ts"), "utf8")).toBe(code);
  });
});

describe("a step's own retries and time limit in a repository", () => {
  const source = `
    import { defineScript, z } from "@volvel/sdk";
    export const check = defineScript({
      path: "orders/check",
      input: z.object({}),
      output: z.object({}),
      run: async () => ({}),
    });
  `;
  const flowYaml = (options: string[]) =>
    [
      "schemaVersion: 1",
      "body:",
      "  nodes:",
      "    start:",
      "      type: trigger",
      "      trigger:",
      "        type: manual",
      "    check:",
      "      type: script",
      "      script: orders/check",
      ...options,
      "  edges:",
      "    - from: start",
      "      to: check",
      "",
    ].join("\n");
  const withFlow = async (text: string) => {
    const dir = await repository(source);
    const file = join(dir, "platform/orders/try.flow.yaml");
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
    return dir;
  };

  test("a flow file that sets them builds as format 6, and carries them as written", async () => {
    const bundle = await buildBundle({
      directory: await withFlow(
        flowYaml(["      retries:", "        limit: 3", "      timeoutSeconds: 120"]),
      ),
    });
    expect(bundle.formatVersion).toBe(6);
    const body = bundle.manifests.find((one) => one.path === "orders/try")?.body as {
      nodes: Record<string, object>;
    };
    expect(body.nodes.check).toEqual({
      type: "script",
      script: "orders/check",
      retries: { limit: 3 },
      timeoutSeconds: 120,
    });
  });

  test("past the bounds, the build refuses with the path", async () => {
    const found = await buildBundle({
      directory: await withFlow(
        flowYaml(["      retries:", "        limit: 11", "      timeoutSeconds: 4000"]),
      ),
    }).catch((error) => error);
    expect(found).toBeInstanceOf(BuildError);
    const said = (found as BuildError).problems.join("\n");
    expect(said).toContain("/body/nodes/check/retries/limit");
    expect(said).toContain("/body/nodes/check/timeoutSeconds");
  });
});
