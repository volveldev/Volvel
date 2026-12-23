import { CORE_VERSION, startTestApp, type TestApp } from "@volvel/control-plane/testing";
import { type BothWays, type Made, startBothWays } from "@volvel/control-plane/testing-both-ways";
import {
  anyJson,
  anyManifest,
  anyText,
  fc,
  PROPERTY_TIMEOUT,
  runs,
  sound,
} from "@volvel/manifest/testing";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { run } from "./cli.js";

/**
 * A resource of any shape that its kind takes is the same made in the console and in the
 * repository (#660), or neither takes it. The resources are #657's. The uses written by hand, which
 * say what each kind is for, are in `both-ways.test.ts`.
 */

let t: TestApp;
let both: BothWays;

beforeAll(async () => {
  t = await startTestApp({ version: CORE_VERSION, maxConnections: 12 });
  both = await startBothWays(t, run);
}, 60_000);
afterAll(async () => {
  await both?.stop();
  await t?.stop();
});

/** The kinds whose resources can be deployed alone, with how many of each are tried. */
const ALONE: Record<string, number> = {
  variable: 4,
  event: 4,
  theme: 4,
  doc: 4,
  data_source: 4,
  role: 4,
  dashboard: 4,
};

/**
 * A page whose top says a `key` is left out until #1593: the console keeps the text and not the key,
 * and the repository takes it.
 */
const saysKey = ({ kind, body }: { kind: string; body: unknown }) =>
  kind === "doc" && /^["']?key["']?\s*:/m.test(String((body as { source?: unknown }).source));

describe.each(Object.entries(ALONE))("a %s of any shape", (kind, cases) => {
  test(
    "is the same both ways, or is refused both ways",
    async () => {
      let same = 0;
      await fc.assert(
        fc.asyncProperty(
          anyManifest(kind)
            .filter(sound)
            .filter((one) => !saysKey(one)),
          async ({ key: _key, ...one }) => {
            const resources = [{ ...one, body: one.body as Record<string, unknown> }];
            const came = await both.sameBothWays({ resources, mayBeRefused: true });
            if (came === "same") same += 1;
          },
        ),
        runs(cases),
      );
      expect(same, `no ${kind} was taken, so nothing was compared`).toBeGreaterThan(0);
    },
    PROPERTY_TIMEOUT,
  );
});

const words = anyText
  .map((text) => [...text.replaceAll("\0", "")].slice(0, 80).join(""))
  .filter((text) => text.trim() !== "");
const type = fc.constantFrom("text", "integer", "number", "boolean", "date", "timestamp", "json");

/** Resources that name one another, which a body of any shape does not: with texts of any sort. */
const connected = fc
  .record({
    text: words,
    title: words,
    value: anyJson,
    columns: fc.dictionary(fc.stringMatching(/^c_[a-z0-9_]{1,6}$/), type, {
      minKeys: 1,
      maxKeys: 4,
    }),
    // Not `H`: it stands for a minute of the workspace's own.
    cron: fc.constantFrom("0 6 * * *", "15 3 * * 1", "30 12 1 * *"),
  })
  .filter(({ value }) => !JSON.stringify(value).includes("\\u0000"))
  .map(({ text, title, value, columns, cron }): Made[] => {
    const fields = [{ name: "who", label: text, type: "text" }];
    const made = (kind: string, path: string, body: Record<string, unknown>): Made => ({
      ...{ kind, path, title, body },
    });
    return [
      made("script", "a/work", {
        ...{ description: text, input: { type: "object" }, output: {}, timeoutSeconds: 30 },
        retries: { limit: 1, delaySeconds: 0, backoff: false },
        uses: { connections: ["a/crm"], secrets: [], variables: ["a/limit"], tables: ["a/orders"] },
        source: {
          language: "typescript",
          code: `// ${JSON.stringify(text)}\nexport default async () => (${JSON.stringify({ text })});\n`,
        },
      }),
      made("variable", "a/limit", { default: text, description: text }),
      made("connection", "a/crm", { connector: "http", description: text }),
      made("table", "a/orders", {
        description: text,
        columns: Object.fromEntries(
          Object.entries(columns).map(([name, type]) => [name, { type }]),
        ),
      }),
      made("model", "a/counts", {
        sql: 'select count(*) as n from "a/orders"',
        triggers: [{ type: "schedule", cron }],
      }),
      made("query", "a/seen", { description: text, sql: "select 1 as one" }),
      made("schedule", "a/nightly", { cron, script: "a/work", input: { value } }),
      made("trigger", "a/hook", { type: "webhook", script: "a/work" }),
      made("trigger", "a/form", { type: "form", script: "a/work", title: text, fields }),
      made("flow", "a/asks", {
        nodes: {
          start: { type: "trigger", trigger: { type: "form", title: text, fields } },
          call: { type: "script", script: "a/work", inputs: { text: JSON.stringify(text) } },
          done: { type: "set", values: { ok: "true" } },
        },
        edges: [
          { from: "start", to: "call" },
          { from: "call", to: "done" },
        ],
      }),
      made("folder", "a/folder", { description: text }),
    ];
  });

test(
  "resources that name one another are the same both ways",
  async () => {
    let same = 0;
    await fc.assert(
      fc.asyncProperty(connected, async (resources) => {
        if ((await both.sameBothWays({ resources, mayBeRefused: true })) === "same") same += 1;
      }),
      // One case: each builds its scripts several times, and takes the longest here. The nightly
      // run tries more. Not made smaller, for each case is two workspaces.
      { ...runs(1), endOnFailure: true },
    );
    expect(same, "none were taken, so nothing was compared").toBeGreaterThan(0);
  },
  PROPERTY_TIMEOUT,
);
