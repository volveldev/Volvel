import { type Static, Type } from "typebox";
import { KIND_PATTERN, named, PATH_PATTERN } from "./envelope.js";
import { setsStepOptions } from "./step-options.js";

const VERSION_PATTERN = "^\\d+\\.\\d+\\.\\d+$";

/**
 * A manifest as a bundle carries it: no workspace. Up to format 2 every one is
 * code-managed. From format 3 a bundle also carries the resources managed in
 * the console, marked `ui`, so that one bundle is everything a workspace runs.
 * From format 4 a manifest may say its key, its title, the name of its tool and
 * the file that defines it.
 */
export const BundleManifest = Type.Object(
  {
    kind: Type.String({ pattern: KIND_PATTERN, maxLength: 63 }),
    schemaVersion: Type.Integer({ minimum: 1 }),
    path: Type.String({ pattern: PATH_PATTERN, maxLength: 255 }),
    ...named,
    ownership: Type.Union([Type.Literal("code"), Type.Literal("ui")]),
    body: Type.Record(Type.String(), Type.Unknown()),
  },
  { additionalProperties: false },
);
export type BundleManifest = Static<typeof BundleManifest>;

/** A manifest's key: the one it gives, or its path. */
export const keyOf = (manifest: { key?: string | undefined; path: string }): string =>
  manifest.key ?? manifest.path;

/** A tool name from a path: letters, digits and underscores, at most 64 characters. */
export function derivedToolName(prefix: string, path: string): string {
  const name = `${prefix}_${path.replace(/\//g, "__").replace(/-/g, "_")}`;
  return name.length <= 64 ? name : name.slice(0, 64);
}

/** The names of the tools every agent is offered, which no script or flow may take. */
export const RESERVED_TOOL_NAMES = [
  "get_run",
  "get_flow_run",
  "list_approvals",
  "decide_approval",
  "get_health",
  "get_figures",
  "get_instance_health",
  "list_tenants",
  "get_tenant_health",
  "get_tenant_figures",
  "get_instance_figures",
  "why_runs_wait",
];

/**
 * The name of the tool an agent sees for a script or a flow: the one its author
 * chose, or one made from its path. Nothing for another kind.
 */
export function toolNameOf(resource: {
  kind: string;
  path: string;
  mcp?: { name: string } | undefined;
}): string | undefined {
  if (resource.kind !== "script" && resource.kind !== "flow") return undefined;
  return (
    resource.mcp?.name ??
    derivedToolName(resource.kind === "script" ? "run" : "start", resource.path)
  );
}

/** Whether a manifest says something only format 4 can carry. */
export const needsFormat4 = (manifest: BundleManifest): boolean =>
  manifest.key !== undefined ||
  manifest.title !== undefined ||
  manifest.mcp !== undefined ||
  manifest.source !== undefined;

/**
 * Whether a manifest says something only format 5 can carry: a flow with an edge that leaves an
 * approval by an outcome (`approved`, `refused` or `timed_out`). A flow written before that has
 * no such edge, and a reader upgrades it (`upgradeFlowBody`); in format 5 it is never upgraded.
 */
export const needsFormat5 = (manifest: BundleManifest): boolean => {
  if (manifest.kind !== "flow") return false;
  const { nodes, edges } = manifest.body as {
    nodes?: Record<string, { type?: string } | null>;
    edges?: { from?: string; output?: string }[];
  };
  return (
    Array.isArray(edges) &&
    edges.some(
      (edge) =>
        edge?.output !== undefined &&
        edge.from !== undefined &&
        nodes?.[edge.from]?.type === "approval",
    )
  );
};

/**
 * Whether a manifest says something only format 6 can carry: a flow whose script or For each step
 * sets its own retries or time limit. An older instance would run it with the script's.
 */
export const needsFormat6 = (manifest: BundleManifest): boolean =>
  manifest.kind === "flow" &&
  setsStepOptions(manifest.body as { nodes?: Record<string, unknown> | null });

/**
 * The format a bundle is written in: the oldest that can carry it, so that it
 * keeps deploying to an instance that has not been upgraded. `least` is the
 * format its other contents need.
 */
export const formatFor = <V extends 1 | 2 | 3 | 4 | 5 | 6>(
  least: V,
  manifests: readonly BundleManifest[],
): V | 4 | 5 | 6 =>
  manifests.some(needsFormat6)
    ? 6
    : manifests.some(needsFormat5)
      ? 5
      : manifests.some(needsFormat4)
        ? 4
        : least;

/**
 * What a file's path inside an app may be made of: parts of letters, digits and `. _ @ ~ -`,
 * each starting with a letter or a digit. A part may also start with `_` or `.` followed by one
 * (such as a bundler's `_commonjsHelpers-1a2b.js`, or `.well-known/assetlinks.json`), but
 * never be `.` or `..`, and the path never starts with `_/`, which Volvel keeps.
 */
export const ASSET_PATH_PATTERN =
  "^[_.]?[A-Za-z0-9][A-Za-z0-9._@~-]*(/[_.]?[A-Za-z0-9][A-Za-z0-9._@~-]*)*$";

/** What is wrong with a file's path inside an app, said so that it can be renamed; or nothing. */
export function assetPathProblem(path: string): string | undefined {
  if (new RegExp(ASSET_PATH_PATTERN).test(path) && path.length <= 500) return undefined;
  return (
    `the file "${path}" has a name that cannot be served. Each part of a path is letters, digits ` +
    `and . _ @ ~ - only (no spaces or accents), starts with a letter, a digit, or one _ or ., ` +
    `and the whole path is 500 characters at most. Rename it: a file of public/ by its name, ` +
    `and a file the build makes in build.rollupOptions.output (entryFileNames, chunkFileNames, ` +
    `assetFileNames).`
  );
}

/**
 * One file of an app. The bundle names it by checksum. The bytes are stored
 * apart, once per tenant, so a bundle stays small and moving it to another
 * workspace moves no files.
 */
export const BundleAsset = Type.Object(
  {
    app: Type.String({
      pattern: PATH_PATTERN,
      maxLength: 255,
      description: "The path of the app resource the file belongs to.",
    }),
    path: Type.String({
      pattern: ASSET_PATH_PATTERN,
      maxLength: 500,
      description: "The file's path inside the app, for example assets/index-3f9a.js.",
    }),
    sha256: Type.String({ pattern: "^[0-9a-f]{64}$" }),
    size: Type.Integer({ minimum: 0 }),
    contentType: Type.String({ maxLength: 100 }),
  },
  { additionalProperties: false },
);
export type BundleAsset = Static<typeof BundleAsset>;

/** The most files one bundle may list. */
export const MAX_BUNDLE_ASSETS = 5000;

/** The most source text one bundle carries, in characters. Beyond it, sources are left out. */
export const MAX_BUNDLE_SOURCE = 4 * 1024 * 1024;

/**
 * The repository's own TypeScript, beside the code built from it, so that the
 * console can show a repository script's source and point a failure at its
 * line. Never a dependency's files: those are only named in the map.
 */
export const BundleSources = Type.Object(
  {
    files: Type.Array(
      Type.Object(
        {
          path: Type.String({ maxLength: 500, description: "Relative to the repository root." }),
          content: Type.String(),
        },
        { additionalProperties: false },
      ),
      { maxItems: 2000 },
    ),
    map: Type.String({
      description: "A source map (version 3) from `code` to the files, without their contents.",
    }),
  },
  { additionalProperties: false },
);
export type BundleSources = Static<typeof BundleSources>;

/**
 * The code written in the console, beside what it compiles to, so a failure in
 * it points at its own line. The console's code sits after the repository's in
 * `code`, from line `line` + 1; `map` covers that part alone.
 */
export const ConsoleSources = Type.Object(
  {
    files: Type.Array(
      Type.Object(
        {
          path: Type.String({ maxLength: 500, description: "`<path>.<kind>.ts`." }),
          content: Type.String(),
        },
        { additionalProperties: false },
      ),
      { maxItems: 2000 },
    ),
    line: Type.Integer({
      minimum: 0,
      description: "How many lines of `code` come before the console's compiled code.",
    }),
    map: Type.String({
      description: "A source map (version 3) from the console's compiled code to the files.",
    }),
  },
  { additionalProperties: false },
);
export type ConsoleSources = Static<typeof ConsoleSources>;

/** The unit of deploy: one workspace's manifests and code, immutable once built. */
export const Bundle = Type.Object(
  {
    formatVersion: Type.Union(
      [
        Type.Literal(1),
        Type.Literal(2),
        Type.Literal(3),
        Type.Literal(4),
        Type.Literal(5),
        Type.Literal(6),
      ],
      {
        description:
          "2 adds `assets`. 3 lets a manifest be console-managed, and then speaks for every " +
          "console-managed resource of the workspace. 4 lets a manifest carry `key`, `title`, `mcp` " +
          "and `source`. 5 lets a flow's edge leave an approval by an outcome (`approved`, `refused`, " +
          "`timed_out`); a flow in a format 1 to 4 bundle is read as written before outcomes, and upgraded. " +
          "6 lets a flow's script and For each steps set their own `retries` and `timeoutSeconds`. " +
          "A bundle is written in the oldest format that can carry it.",
      },
    ),
    sdkVersion: Type.String({ pattern: VERSION_PATTERN }),
    core: Type.Object(
      {
        min: Type.String({
          pattern: VERSION_PATTERN,
          description: "Lowest core version it runs on.",
        }),
        below: Type.String({
          pattern: VERSION_PATTERN,
          description: "First core version it does not run on.",
        }),
      },
      { additionalProperties: false },
    ),
    manifests: Type.Array(BundleManifest),
    code: Type.String({ description: "One ES module exporting every code-backed resource." }),
    assets: Type.Optional(
      Type.Array(BundleAsset, {
        maxItems: MAX_BUNDLE_ASSETS,
        description: "The files of the bundle's apps. From format 2.",
      }),
    ),
    sources: Type.Optional(BundleSources),
    consoleSources: Type.Optional(ConsoleSources),
    digest: Type.String({
      pattern: "^[0-9a-f]{64}$",
      description: "SHA-256 over the other fields.",
    }),
  },
  {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "bundle.schema.json",
    title: "Bundle",
    description: "An immutable package of one workspace's manifests and code.",
    additionalProperties: false,
  },
);
export type Bundle = Static<typeof Bundle>;

export { bundleDigest } from "./digest.js";

function parts(version: string): [number, number, number] {
  // A prerelease (`0.6.0-next.1`) is the version it leads to; its tag is not a number.
  const [major = 0, minor = 0, patch = 0] = (version.split(/[-+]/)[0] ?? "").split(".").map(Number);
  return [major, minor, patch];
}

export function compareVersions(a: string, b: string): number {
  const [left, right] = [parts(a), parts(b)];
  for (let index = 0; index < 3; index++) {
    const difference = (left[index] as number) - (right[index] as number);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** Whether a core at `coreVersion` can run a bundle built for `range`. */
export function coreInRange(coreVersion: string, range: { min: string; below: string }): boolean {
  return (
    compareVersions(coreVersion, range.min) >= 0 && compareVersions(coreVersion, range.below) < 0
  );
}

/**
 * Whether a core can run a bundle, and if not, which of the two is behind.
 *
 * A bundle states the range of cores its SDK knew about. A newer core is
 * outside that range by definition, but it knows something the bundle could
 * not: which older bundles it still runs. So a core at or past the range's
 * end accepts the bundle as long as the bundle was built for a core no older
 * than `oldestSupported`. That is what lets an instance be upgraded without
 * every tenant rebuilding at once.
 */
export function bundleCompatibility(
  coreVersion: string,
  range: { min: string; below: string },
  oldestSupported: string,
): "ok" | "core_too_old" | "bundle_too_old" {
  if (compareVersions(coreVersion, range.min) < 0) return "core_too_old";
  if (compareVersions(coreVersion, range.below) < 0) return "ok";
  return compareVersions(range.min, oldestSupported) >= 0 ? "ok" : "bundle_too_old";
}
