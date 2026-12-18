import { isDeepStrictEqual } from "node:util";
import {
  checkTenantResources,
  parseRepositoryConfig,
  parseResourceFiles,
  parseTenantFiles,
  platformKinds,
  renderResourceFiles,
  renderTenantFiles,
} from "../../../packages/manifest/dist/index.js";
import { hold, none, only, textLike } from "../harness.mjs";
import extracted from "../seeds/resources.json" with { type: "json" };

// The YAML reader warns of a tag it does not know on the process, once per file: a made input has
// thousands. They are what it should do, and not what this harness looks at.
const emitWarning = process.emitWarning;
process.emitWarning = function (warning, ...rest) {
  if ((warning?.name ?? rest[0]?.type ?? rest[0]) === "YAMLWarning") return;
  return emitWarning.call(this, warning, ...rest);
};

/** Files as bytes: each file's path on its first line, then its content; files apart by a NUL. */
const fromBytes = (data) =>
  data
    .toString("utf8")
    .split("\u0000")
    .map((file) => {
      const end = file.indexOf("\n");
      return end === -1
        ? { path: file, content: "" }
        : { path: file.slice(0, end), content: file.slice(end + 1) };
    });
const toBytes = (files) =>
  Buffer.from(files.map((file) => `${file.path}\n${file.content}`).join("\u0000"), "utf8");

const { paths, contents } = extracted;
const seeds = [
  ...contents.map((content, i) => [{ path: paths[i % paths.length], content }]),
  [
    { path: "volvel.yaml", content: "roots: [platform]\nignore: [old]\ndocs: [docs]\n" },
    { path: "orders/sync.script.yaml", content: "title: Sync\nschemaVersion: 1\nbody: {}\n" },
    { path: "orders/sync.script.ts", content: "export default async () => 1;\n" },
  ],
  [
    {
      path: "roles/clerk.role.yaml",
      content: "title: Clerk\nschemaVersion: 1\nbody:\n  grants: []\n",
    },
  ],
  [{ path: "a.variable.yaml", content: "a: &a [*a, *a]\nb: &b [*a, *a, *a]\nc: [*b, *b, *b]\n" }],
  [{ path: "docs/guide/start.md", content: "---\ntitle: Start\n---\n# Start\n" }],
];
const words =
  `title: schemaVersion: body: key: kind: path: folder.yaml pipeline.yaml volvel.yaml roots:
  ignore: docs: entry: resources: .script.yaml .flow.yaml .table.yaml .role.yaml .group.yaml
  .variable.yaml .model.yaml .script.ts .md docs/ ../ ./ / \\ __proto__ constructor prototype
  &a *a !!binary !!js/function !!str !!map ? - [ ] { } | > --- ... %YAML %TAG \t \n "  ' #`.split(
    /\s+/,
  );
const kindNames = platformKinds.map((kind) => kind.kind);

/** The same resources, in any order, with their keys in any order. */
const byName = (list) =>
  [...list].sort((a, b) => (`${a.kind} ${a.key}` < `${b.kind} ${b.key}` ? -1 : 1));
const sameResources = (a, b) => isDeepStrictEqual(byName(a), byName(b));

/** @type {import("../harness.mjs").Harness} */
export default {
  name: "resources",
  what:
    "parseResourceFiles, parseTenantFiles and parseRepositoryConfig (YAML resource files): none " +
    "throws, each names what is wrong in words, and tenant resources that pass their checks " +
    "are read the same again from the files written from them.",
  seeds,
  arbitrary: (fc) =>
    fc.array(
      fc.record({
        path: fc.oneof(
          fc.constantFrom(...paths),
          fc
            .tuple(
              fc.stringMatching(/^[a-z][a-z0-9_/-]{0,20}$/),
              fc.constantFrom(...kindNames, "role", "group"),
            )
            .map(([stem, kind]) => `${stem}.${kind}.yaml`),
          fc.string(),
        ),
        content: textLike(fc, { seeds: contents, words, maxLength: 600 }),
      }),
      { minLength: 1, maxLength: 4 },
    ),
  fromBytes,
  toBytes,
  sync: true,
  runs: 4500,
  instrument: ["packages/manifest/dist/", "yaml/"],
  check(files) {
    const read = only(none, () => parseResourceFiles(files));
    hold(
      read.problems.every((one) => typeof one === "string" && one.length > 0),
      "a problem with no words",
    );
    if (read.manifests.length > 0)
      only(none, () => renderResourceFiles(read.manifests, platformKinds));

    const tenant = only(none, () => parseTenantFiles(files));
    hold(
      tenant.problems.every((one) => typeof one === "string" && one.length > 0),
      "a problem with no words",
    );
    // What the tenant checks take is written to files, and read again the same.
    if (
      tenant.resources.length > 0 &&
      only(none, () => checkTenantResources(tenant.resources)).length === 0
    ) {
      const written = only(none, () => renderTenantFiles(tenant.resources));
      const again = only(none, () => parseTenantFiles(written));
      hold(
        sameResources(again.resources, tenant.resources),
        () => `tenant files read again differ: ${JSON.stringify(tenant.resources).slice(0, 200)}`,
      );
    }

    for (const file of files) {
      const config = only(none, () => parseRepositoryConfig(file.content));
      hold(
        Array.isArray(config.problems) && typeof config.config === "object",
        "no config and no problems",
      );
    }
  },
};
