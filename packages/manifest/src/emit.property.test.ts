import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import type { BundleManifest } from "./bundle.js";
import { renderSchemas } from "./emit.js";
import {
  DOC_KIND,
  FOLDER_KIND,
  parseRepositoryFiles,
  parseResourceFiles,
  renderRepositoryFiles,
  renderResourceFiles,
} from "./files.js";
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

/** What only the reader can know of a file: how its text is written, and where it is kept. */
const NOT_THE_SCHEMAS =
  /as a block|not a resource path|top of a folder|needs its source|not named|has no source/;

/** A repository where `kept/` gives no path, so a file in it says its own. */
const KEPT = { folder: "platform", roots: [] };

describe("the schema of a kind's file takes what is read from the file, and refuses the rest", () => {
  const agrees = (kind: string) => {
    const accepts = schemaOf("files", kind);
    fc.assert(
      fc.property(anyOrChanged(kind), (one) => {
        // A path from a file's name is not in the file, so a long one is said there. The file of a
        // folder never says its path.
        const long = typeof one.path === "string" && one.path.length > 255;
        if (long && kind === FOLDER_KIND) return;
        const manifest = long
          ? { ...one, source: { file: `kept/a.${kind}.yaml`, generated: false } }
          : one;
        let files: ReturnType<typeof renderResourceFiles>;
        try {
          files = long
            ? renderRepositoryFiles([manifest], platformKinds, KEPT)
            : renderResourceFiles([manifest], platformKinds);
        } catch {
          return; // No resource the console holds, so no file to read.
        }
        const read = long
          ? parseRepositoryFiles(files, { ...KEPT, kinds: new Set([kind]) })
          : parseResourceFiles(files);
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
  test.each(kinds)("%s", agrees, PROPERTY_TIMEOUT);
});
