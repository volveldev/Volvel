import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BundleManifest } from "@volvel/manifest";
import { anyManifest, anyText, fc, PROPERTY_TIMEOUT, runs, sound } from "@volvel/manifest/testing";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildRepository } from "./build.js";
import { convertRepository } from "./convert.js";

const sdk = fileURLToPath(
  new URL("../../../examples/acme/node_modules/@volvel/sdk", import.meta.url),
);
let scratch = "";
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "convert-property-"));
});
afterAll(() => rm(scratch, { recursive: true, force: true }));

/** The `define*` of the kinds a repository of nothing else can build. */
const DEFINES: Record<string, string> = {
  variable: "defineVariable",
  query: "defineQuery",
  role: "defineRole",
  theme: "defineTheme",
  connection: "defineConnection",
  connection_group: "defineConnectionGroup",
  data_source: "defineDataSource",
  model: "defineModel",
  interface: "defineInterface",
};

/** How a piece of TypeScript is written: which quotes, which commas, which comments. */
const style = fc.record({
  quote: fc.constantFrom('"', "'", "`"),
  bare: fc.boolean(),
  comma: fc.boolean(),
  gap: fc.constantFrom("", " ", "\n", " /* } ) ' */ ", " // it's ({\n"),
});
type Style = typeof style extends fc.Arbitrary<infer T> ? T : never;

/** A value written out in TypeScript. */
function literal(value: unknown, how: Style): string {
  const { quote, gap } = how;
  if (typeof value === "string") {
    const inner = JSON.stringify(value)
      .slice(1, -1)
      .replaceAll('\\"', '"')
      .replaceAll(quote, `\\${quote}`);
    return `${quote}${quote === "`" ? inner.replaceAll("${", "\\${") : inner}${quote}`;
  }
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  const parts = Array.isArray(value)
    ? value.map((one) => literal(one, how))
    : Object.entries(value).map(([name, one]) => {
        const key =
          how.bare && /^[A-Za-z_$][\w$]*$/.test(name)
            ? name
            : literal(name, { ...how, quote: how.quote === "`" ? '"' : how.quote });
        return `${key}:${gap}${literal(one, how)}`;
      });
  const [open, close] = Array.isArray(value) ? "[]" : "{}";
  return `${open}${gap}${parts.join(`,${gap}`)}${how.comma && parts.length ? "," : ""}${gap}${close}`;
}

/** What a build takes of a generated body: SQL that is read, and a connector that is there. */
function buildable(kind: string, body: Record<string, unknown>, words: string): object {
  if (kind === "query")
    return { description: words, sql: `select 1 as one\n-- ${words.replace(/[\r\n\0]/g, " ")}\n` };
  if (kind === "model")
    return {
      description: words,
      sql: `select 1 as one, '${words.replace(/'/g, "''").replace(/[\r\0]/g, "")}' as two`,
    };
  if (kind === "interface")
    return {
      title: "a",
      description: words,
      // A page's title is at most 100 characters.
      pages: [{ id: "a", title: [...words].slice(0, 100).join("") || "a", widgets: [] }],
    };
  return kind.startsWith("connection") ? { ...body, connector: "http" } : body;
}
const resource = fc
  .tuple(
    fc.constantFrom(...Object.keys(DEFINES)).chain((kind) => anyManifest(kind)),
    anyText,
  )
  .map(
    ([{ title, key: _key, ...one }, words]) =>
      ({
        ...one,
        ...(title === undefined || one.kind === "interface" ? {} : { title }),
        body: buildable(one.kind, one.body, words),
      }) as BundleManifest,
  )
  .filter(sound);

/** A repository whose code is these definitions, each written in its own way. */
async function repositoryOf(written: [BundleManifest, Style][], directory: string) {
  await mkdir(join(directory, "node_modules/@volvel"), { recursive: true });
  await symlink(sdk, join(directory, "node_modules/@volvel/sdk"));
  await writeFile(join(directory, "package.json"), '{"type":"module"}');
  await mkdir(join(directory, "src"));
  const names = [...new Set(written.map(([one]) => DEFINES[one.kind]))].join(", ");
  const code = written.map(([{ kind, path, title, body }, how], index) => {
    const options = literal({ path, ...(title ? { title } : {}), ...body }, how);
    return `export const one${index} = ${DEFINES[kind]}(${options});\n`;
  });
  await writeFile(
    join(directory, "src/index.ts"),
    `import { ${names} } from "@volvel/sdk";\n${code.join("")}`,
  );
}

/** What a build gives, without who owns each resource and the file it is in: converting changes those. */
async function built(directory: string) {
  const { bundle } = await buildRepository({ directory, withoutAppSources: true });
  return bundle.manifests
    .map(({ ownership: _by, source: _file, ...one }) => one)
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

test(
  "volvel convert turns definitions into files that read back to the same manifests",
  async () => {
    let made = 0;
    await fc.assert(
      fc.asyncProperty(
        fc
          .uniqueArray(fc.tuple(resource, style), {
            minLength: 1,
            maxLength: 5,
            selector: ([one]) => one.path,
          })
          // A workspace has one theme.
          .filter((all) => all.filter(([one]) => one.kind === "theme").length < 2),
        async (written) => {
          const directory = join(scratch, String(made++));
          await repositoryOf(written, directory);
          const before = await built(directory);
          const { converted, left } = await convertRepository({ directory });
          expect(left).toEqual([]);
          expect(converted).toHaveLength(written.length);
          expect(await built(directory)).toEqual(before);
          await rm(directory, { recursive: true, force: true });
        },
      ),
      runs(3),
    );
  },
  PROPERTY_TIMEOUT,
);
