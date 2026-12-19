import { type Static, Type } from "typebox";

/** One or more segments joined by "/". See the phase 0 doc for the grammar. */
export const PATH_PATTERN = "^[a-z0-9][a-z0-9_-]*(/[a-z0-9][a-z0-9_-]*)*$";
export const KIND_PATTERN = "^[a-z][a-z0-9_]*$";
export const SLUG_PATTERN = "^[a-z0-9]+(-[a-z0-9]+)*$";
const UUID_PATTERN = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

const SCHEMA_DIALECT = "https://json-schema.org/draft/2020-12/schema";

/** A tool's name as an agent sees it: what MCP clients accept, in one case. */
export const MCP_NAME_PATTERN = "^[a-z][a-z0-9_]{0,63}$";

/** Folders a build never reads, beside every folder whose name starts with ".". */
export const NOT_THE_REPOSITORY: ReadonlySet<string> = new Set(["node_modules", "dist", "build"]);

/** A name in a path: it does not start with ".", and holds no "/", "\\", ":" or control character. */
const NAME = "[^/\\\\:.\\x00-\\x1f][^/\\\\:\\x00-\\x1f]*";

const GIT_SHORT_NAME = "(?!(?:.*/)?[Gg][Ii][Tt]~1(?:/|$))";

/**
 * A path inside a repository, from its root, that a file may be written at: names joined by "/".
 * No name is empty or starts with "." (so no "..", ".git" or ".github"), none holds a backslash,
 * a ":" or a control character, and none is `git~1`, the short name some systems give `.git`.
 * The path does not start with "/" or a drive. So it never leads out of the folder it is read
 * from, or into what git keeps there.
 */
export const REPOSITORY_PATH_PATTERN = `^${GIT_SHORT_NAME}${NAME}(?:/${NAME})*$`;
const repositoryPath = new RegExp(REPOSITORY_PATH_PATTERN);

/** Whether a file may be written at a path from the repository's root (`REPOSITORY_PATH_PATTERN`). */
export const isRepositoryPath = (path: string): boolean => repositoryPath.test(path);

/**
 * Where a resource's file is kept, as a bundle says it (`source.file`): a path a file may be
 * written at (`REPOSITORY_PATH_PATTERN`) in no folder a build never reads (`NOT_THE_REPOSITORY`),
 * since a build finds no resource there.
 */
export const SOURCE_FILE_PATTERN = `^(?!(?:.*/)?(?:${[...NOT_THE_REPOSITORY].join("|")})/)${GIT_SHORT_NAME}${NAME}(?:/${NAME})*$`;
const sourceFile = new RegExp(SOURCE_FILE_PATTERN);

/** Whether a bundle's `source.file` is one a build could have found (`SOURCE_FILE_PATTERN`). */
export const isSourceFile = (path: string): boolean => sourceFile.test(path);

/**
 * What a resource says about itself beside its kind, path and body. All of it
 * is optional, and a bundle that carries any of it is in format 4.
 */
export const named = {
  key: Type.Optional(
    Type.String({
      pattern: PATH_PATTERN,
      maxLength: 255,
      description:
        "The resource's identity, unique within the workspace. It never changes. Left out when it is the path the resource was made at.",
    }),
  ),
  title: Type.Optional(
    Type.String({ minLength: 1, maxLength: 200, description: "What people read." }),
  ),
  mcp: Type.Optional(
    Type.Object(
      {
        name: Type.String({
          pattern: MCP_NAME_PATTERN,
          description: "The name of the tool an agent sees, chosen by the author.",
        }),
      },
      { additionalProperties: false },
    ),
  ),
  source: Type.Optional(
    Type.Object(
      {
        file: Type.String({
          minLength: 1,
          maxLength: 500,
          pattern: SOURCE_FILE_PATTERN,
          description: "The file that defines the resource, relative to the repository root.",
        }),
        generated: Type.Boolean({
          description:
            "Whether the file runs code to produce the resource, so only the repository can change it.",
        }),
      },
      { additionalProperties: false },
    ),
  ),
};

const envelopeFields = {
  kind: Type.String({
    pattern: KIND_PATTERN,
    maxLength: 63,
    description: "The resource kind, for example script.",
  }),
  schemaVersion: Type.Integer({
    minimum: 1,
    description: "The version of this kind's body schema.",
  }),
  path: Type.String({
    pattern: PATH_PATTERN,
    maxLength: 255,
    description:
      "The resource's address and folder, unique within the workspace. A rename changes it and keeps the key.",
  }),
  ...named,
  ownership: Type.Union([Type.Literal("code"), Type.Literal("ui")], {
    description: "Whether the resource is managed from a repository or from the interface.",
  }),
  body: Type.Record(Type.String(), Type.Unknown(), {
    description: "Kind-specific definition, validated by the kind's own schema.",
  }),
};

const workspace = Type.String({
  pattern: SLUG_PATTERN,
  maxLength: 63,
  description: "Slug of the workspace the resource belongs to.",
});

/**
 * What the build emits and a bundle contains: a resource named by path only.
 * A bundle can be deployed to any workspace, so its manifests leave the
 * workspace out and the control plane fills it in.
 */
export const Manifest = Type.Object(
  { ...envelopeFields, workspace: Type.Optional(workspace) },
  {
    $schema: SCHEMA_DIALECT,
    $id: "manifest.schema.json",
    title: "Manifest",
    description: "The authored, language-neutral description of a resource.",
    additionalProperties: false,
  },
);
export type Manifest = Static<typeof Manifest>;

/** What the registry holds: a manifest plus the identity the control plane assigns. */
export const StoredResource = Type.Object(
  {
    ...envelopeFields,
    workspace,
    id: Type.String({
      pattern: UUID_PATTERN,
      description: "Immutable internal ID. A rename keeps it.",
    }),
    version: Type.Integer({
      minimum: 1,
      description: "Assigned by the control plane on each change.",
    }),
  },
  {
    $schema: SCHEMA_DIALECT,
    $id: "resource.schema.json",
    title: "StoredResource",
    description: "A resource as held by the control plane.",
    additionalProperties: false,
  },
);
export type StoredResource = Static<typeof StoredResource>;

/** The files that make up the language-neutral manifest contract. */
export const envelopeSchemas = {
  "manifest.schema.json": Manifest,
  "resource.schema.json": StoredResource,
} as const;
