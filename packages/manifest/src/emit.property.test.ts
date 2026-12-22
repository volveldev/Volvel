import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import type { BundleManifest } from "./bundle.js";
import { renderSchemas } from "./emit.js";
import { DOC_KIND, parseResourceFiles, renderResourceFiles } from "./files.js";
import { platformKinds } from "./kinds.js";
import { anyChange, anyManifest, consoleKinds, taken } from "./testing/arbitraries.js";
import { fc, PROPERTY_TIMEOUT, runs } from "./testing/properties.js";

const ajv = new Ajv2020({ strict: false });
const schemas = renderSchemas();
const versionOf = (kind: string) =>
  platformKinds.find((one) => one.kind === kind)?.schemaVersion as number;
const schemaOf = (folder: "kinds" | "files", kind: string): ValidateFunction =>
  ajv.compile(JSON.parse(schemas[`${folder}/${kind}.v${versionOf(kind)}.schema.json`] as string));

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
/** A resource, or one with a change that most kinds refuse. */
const anyOrChanged = (kind: string) =>
  fc
    .oneof(
      anyManifest(kind),
      fc.tuple(anyManifest(kind), anyChange).map(([one, change]) => change(one)),
    )
    .filter(
      (one): one is BundleManifest => isObject(one) && one.kind === kind && isObject(one.body),
    );

describe("the schema of a kind takes what the kind takes, and refuses what it refuses", () => {
  test.each(consoleKinds)(
    "%s",
    (kind) => {
      const accepts = schemaOf("kinds", kind);
      fc.assert(
        fc.property(anyOrChanged(kind), ({ body }) => {
          const manifest = {
            kind,
            schemaVersion: versionOf(kind),
            path: "a",
            ownership: "ui",
            body,
          };
          expect(accepts(body)).toBe(taken(manifest));
        }),
        runs(40),
      );
    },
    PROPERTY_TIMEOUT,
  );
});

/** Long names and a blank title, which the schema of a file takes and Volvel refuses (#991). */
const looseNames = ({ path, key, title }: BundleManifest) =>
  [path, key].some((one) => typeof one === "string" && one.length > 255) ||
  (typeof title === "string" && title.trim() === "");
/** What only the reader can know of a file: how its text is written, and where it is kept. */
const NOT_THE_SCHEMAS =
  /as a block|not a resource path|top of a folder|needs its source|not named|has no source/;

describe("the schema of a kind's file takes what is read from the file, and refuses the rest", () => {
  const agrees = (kind: string, which: (one: BundleManifest) => boolean) => {
    const accepts = schemaOf("files", kind);
    fc.assert(
      fc.property(anyOrChanged(kind).filter(which), (manifest) => {
        let files: ReturnType<typeof renderResourceFiles>;
        try {
          files = renderResourceFiles([manifest], platformKinds);
        } catch {
          return; // No resource the console holds, so no file to read.
        }
        const read = parseResourceFiles(files);
        const written = files.find((one) => one.path.endsWith(".yaml"));
        if (!written || read.problems.some((one) => NOT_THE_SCHEMAS.test(one))) return;
        let said: unknown;
        try {
          said = parse(written.content, { version: "1.2" });
        } catch {
          return; // Not YAML, which the round trip of the files is about.
        }
        expect(accepts(said)).toBe(read.problems.length === 0 && read.manifests.every(taken));
      }),
      runs(40),
    );
  };
  const kinds = consoleKinds.filter((kind) => kind !== DOC_KIND);
  test.each(kinds)("%s", (kind) => agrees(kind, (one) => !looseNames(one)), PROPERTY_TIMEOUT);
  test.skip("a path or a key that is too long, and a blank title (#991)", () =>
    agrees("variable", looseNames));
});
