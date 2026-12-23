import { trimTrailingSlashes } from "@volvel/markup/slashes";
import { isRounded } from "@volvel/widgets/internal/json";
import { withoutFieldOrder } from "@volvel/widgets/schema-order";
import {
  Document,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  type Node,
  parse,
  parseDocument,
  Scalar,
  type ScalarTag,
  stringify,
  type Tags,
  visit,
} from "yaml";
import type { BundleManifest } from "./bundle.js";
import {
  isRepositoryPath,
  isSourceFile,
  KIND_PATTERN,
  NOT_THE_REPOSITORY,
  PATH_PATTERN,
} from "./envelope.js";
import { lastLineHas } from "./last-line.js";
import type { KindDefinition } from "./registry.js";

/**
 * Console-managed resources as files in a tenant's repository.
 *
 * Each resource is one YAML file, `<path>.<kind>.yaml`, under a reserved
 * folder. A resource with source keeps it beside the YAML, as
 * `<path>.<kind>.ts`. The path and the kind come from the file name alone, so
 * the two cannot disagree and renaming a resource is renaming its files.
 *
 * Writing is deterministic: the same resources always give the same bytes, so
 * a commit shows only what changed.
 */

/** The folder the files live in, relative to the repository's root, unless a repository says otherwise. */
export const RESOURCE_FOLDER = "platform";

/** The kind of a page of documentation. Its file is Markdown, not YAML. */
export const DOC_KIND = "doc";

/**
 * The kind of a folder's own file (decision 0031). It is named for what it is and not for its
 * path: `inventory/folder.yaml` is the file of the folder `inventory`, and its resource path is
 * `inventory/folder`.
 */
export const FOLDER_KIND = "folder";

/** The name of a folder's file, in the folder it names. */
export const FOLDER_FILE = "folder.yaml";

/** The last part of a folder file's path. No resource of another kind may end its path with it. */
export const FOLDER_NAME = "folder";

/**
 * A pipeline's file before 0.13 (decision 0027): `vetbase/pipeline.yaml`. For one minor release
 * it is read as the folder file `vetbase/folder`, with a warning, and `volvel upgrade` renames it.
 */
export const PIPELINE_FILE = "pipeline.yaml";

/**
 * The kind a pipeline's file had before 0.13, at the folder's own path. The instance reads a
 * manifest of this kind as a folder file (`asFolderFile`) while it keeps older bundles working.
 */
export const PIPELINE_KIND = "pipeline";

/** The resource path of a folder's file: `inventory/folder` for the folder `inventory`. */
export const folderFilePath = (folder: string) => `${folder}/${FOLDER_NAME}`;

/** The folder a folder file names, from the file's resource path: `inventory` for `inventory/folder`. */
export function folderOfFilePath(path: string): string | undefined {
  return path.endsWith(`/${FOLDER_NAME}`) ? path.slice(0, -`/${FOLDER_NAME}`.length) : undefined;
}

/**
 * What is wrong with a resource's path for its kind, as a folder's file takes the last part
 * `folder` (decision 0031): a folder file's path is `<folder>/folder`, and no other kind's path
 * ends in `folder`. Undefined when nothing is. The deploy, the build and a draft say the same.
 */
export function folderPathProblem(kind: string, path: string): string | undefined {
  const last = path.split("/").at(-1);
  if (kind === FOLDER_KIND) {
    if (last !== FOLDER_NAME || !path.includes("/")) {
      return `a folder's file is at <folder>/${FOLDER_NAME}, kept as <folder>/${FOLDER_FILE}. The top of the workspace is not a folder, so it has no file.`;
    }
    return undefined;
  }
  if (last === FOLDER_NAME) {
    return `${path} is the path of a folder's file. Give the ${kind.replaceAll("_", " ")} another name.`;
  }
  return undefined;
}

/**
 * A manifest as this release reads it: one of a pipeline's file from before 0.13 (kind
 * `pipeline` at the folder's path) becomes the folder file at `<folder>/folder`, with the same
 * body. Its key becomes the new path unless it said another. Every other manifest is as it is.
 */
export function asFolderFile<M extends BundleManifest>(manifest: M): M {
  if (manifest.kind !== PIPELINE_KIND) return manifest;
  const { key, ...rest } = manifest;
  return {
    ...rest,
    kind: FOLDER_KIND,
    path: folderFilePath(manifest.path),
    ...(key !== undefined && key !== manifest.path ? { key } : {}),
  } as M;
}

/**
 * The folder a file names when it is a folder's file, by its name: `vetbase` for
 * `vetbase/folder.yaml`, or for `vetbase/pipeline.yaml` (`legacy`). The top is `""`.
 */
function folderFileOf(file: string): { folder: string; legacy: boolean } | undefined {
  for (const [name, legacy] of [
    [FOLDER_FILE, false],
    [PIPELINE_FILE, true],
  ] as const) {
    if (file === name) return { folder: "", legacy };
    if (file.endsWith(`/${name}`)) return { folder: file.slice(0, -`/${name}`.length), legacy };
  }
  return undefined;
}

/** The folders of a list, to look up. By the list itself, which nobody changes once it is made. */
const listed = new WeakMap<readonly string[], ReadonlySet<string>>();

/**
 * The longest folder of a list that holds a path; the path `itself` counts too when that is asked.
 * It looks up each folder the path is in, so a long list in `volvel.yaml` costs no more than a short one.
 */
function holding(path: string, list: readonly string[], itself = false): string | undefined {
  let folders = listed.get(list);
  if (folders === undefined) {
    folders = new Set(list);
    listed.set(list, folders);
  }
  if (itself && folders.has(path)) return path;
  for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
    const folder = path.slice(0, at);
    if (folders.has(folder)) return folder;
  }
  return undefined;
}

/** The longest root that holds a path: the console's folder is always one. */
function rootHolding(
  path: string,
  { folder, roots = [] }: Pick<RepositoryPlaces, "folder" | "roots">,
  itself = false,
): string | undefined {
  const root = holding(path, roots, itself);
  const inFolder = path.startsWith(`${folder}/`) || (itself && path === folder);
  return inFolder && folder.length >= (root?.length ?? 0) ? folder : root;
}

/**
 * The folder a folder's file names, by where it is: under the longest docs root that holds it
 * (a folder of pages keeps its file beside them), else under the longest root. `""` when it is
 * at the top of one, and undefined when it is under none.
 */
function placedFolder(
  dir: string,
  docs: readonly string[],
  places: Pick<RepositoryPlaces, "folder" | "roots">,
): string | undefined {
  const root = holding(dir, docs, true) ?? rootHolding(dir, places, true);
  return root === undefined ? undefined : dir.slice(root.length + 1);
}

/** What is said of a file named as other kinds are, `<path>.folder.yaml`: the name it is to have. */
const misnamedFolder = (file: string, path: string) => {
  const at = file.lastIndexOf("/") + 1;
  return `${file}: a folder's file is ${file.slice(0, at)}${path.slice(path.lastIndexOf("/") + 1)}/${FOLDER_FILE}, in the folder it names.`;
};

/** What is said of a `folder.yaml` at the top of a folder of resources or of pages, which is no folder. */
const topFolder = (file: string) =>
  `${file}: the top of a folder of resources is not a folder, so it has no ${FOLDER_FILE}. Keep it in the folder it names, as <folder>/${FOLDER_FILE}.`;

/** What is said of a `pipeline.yaml`, read as a folder's file for one minor release. */
const renamedPipeline = (file: string) =>
  `${file} is now ${file.slice(0, -PIPELINE_FILE.length)}${FOLDER_FILE}. Run volvel upgrade to rename it.`;

/** What is said of a folder with both files. */
const bothFolderFiles = (dir: string) =>
  `${dir}/${PIPELINE_FILE}: ${dir} has a ${FOLDER_FILE} too. Keep ${FOLDER_FILE}, which replaces ${PIPELINE_FILE}, and remove ${PIPELINE_FILE}.`;

/**
 * A page of documentation is kept as it is read: one Markdown file,
 * `<path>.md`, under a folder of pages. The file is the page's whole source,
 * frontmatter and all, so what the console saves and what a repository holds
 * are the same bytes. Its path comes from where it is under that folder.
 *
 * The folders of pages are the ones a repository names under `docs:` in its
 * configuration. When it names none, there is one: `docs` inside the folder
 * the console writes to.
 */
export function docsRoots(config: Pick<RepositoryConfig, "docs"> | undefined, folder: string) {
  return config?.docs && config.docs.length > 0 ? config.docs : [`${folder}/docs`];
}

/** The page a Markdown file is, by where it is under a folder of pages. None when it is under none. */
function docStem(file: string, docs: readonly string[]): string | undefined {
  if (!file.endsWith(".md")) return undefined;
  const root = holding(file, docs);
  return root === undefined ? undefined : file.slice(root.length + 1, -".md".length);
}

const FENCE = /^---[ \t]*$/;

/** What the top of a page says of its own identity and title, when it can be read. */
function docNames(source: string): { key?: unknown; title?: unknown } {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  if (!FENCE.test(lines[0] ?? "")) return {};
  const close = lines.findIndex((line, index) => index > 0 && FENCE.test(line));
  if (close === -1) return {};
  try {
    const read = parse(lines.slice(1, close).join("\n"), { version: "1.2" });
    return read !== null && typeof read === "object" && !Array.isArray(read)
      ? (read as { key?: unknown; title?: unknown })
      : {};
  } catch {
    // What is wrong with it is said when the page itself is checked.
    return {};
  }
}

/** A page's file read into its manifest. Its body is the file. */
function docManifest(path: string, source: string): BundleManifest {
  const { key, title } = docNames(source);
  const identity = typeof key === "string" && new RegExp(PATH_PATTERN).test(key) ? key : path;
  return {
    kind: DOC_KIND,
    schemaVersion: 1,
    path,
    ...(identity !== path ? { key: identity } : {}),
    ...(typeof title === "string" && title.trim() !== "" ? { title: title.trim() } : {}),
    ownership: "ui",
    body: { source },
  };
}

export interface ResourceFile {
  /** Relative to the reserved folder, with forward slashes: `orders/sync.script.yaml`. */
  path: string;
  content: string;
}

/** The kinds whose manifest names code in the bundle, and so carries `entry` and may carry `source`. */
const CODE_KINDS = new Set(["script", "connector", "trigger_source"]);

/**
 * The kinds that may have a `.ts` beside their YAML: those above, and a model, whose code form
 * (`language: typescript`, decision 0017) is kept as a console script is. A SQL model is one file.
 */
const MAY_HAVE_CODE = new Set([...CODE_KINDS, "model"]);

/** Whether a resource of this kind, with this body, carries code: a code kind, or a code model. */
export function carriesCode(kind: string, body: unknown): boolean {
  if (CODE_KINDS.has(kind)) return true;
  return (
    kind === "model" &&
    typeof body === "object" &&
    body !== null &&
    (body as { language?: unknown }).language === "typescript"
  );
}

/**
 * The export a console-managed resource has in the bundle. It is derived from
 * the path, never stored in a file, and no two paths give the same name.
 */
export function entryFor(kind: string, path: string): string {
  const mangled = path.replace(/[_/-]/g, (char) =>
    char === "_" ? "_u" : char === "-" ? "_d" : "_s",
  );
  return `ui_${kind}_${mangled}`;
}

/** Characters YAML has no way to hold but in double quotes: every control character but a tab and a line end. */
const CONTROL = /[^\P{Cc}\t\n]/u;

/** Text of only spaces, tabs and line ends that is more than line ends. */
const blank = (text: string) => /^[ \t\n]+$/.test(text) && /[ \t]/.test(text);

/** Whether text cannot be written as a block, `|`, and read back as it was: it is in quotes. */
const onlyInQuotes = (text: string) => CONTROL.test(text) || blank(text);

/**
 * How text is written, where the library's own way is not read back as it was (#987, #989):
 * blank text goes in quotes, since a block of it does not say how far it is indented; and a
 * literal block stays one when its last line is only spaces or tabs, where the library writes
 * quotes. Everything else is written as it always was.
 */
const text = (string: ScalarTag): ScalarTag => ({
  ...string,
  stringify(item, ctx, onComment, onChompKeep) {
    const write = (as: Partial<Scalar>) =>
      string.stringify?.(
        Object.assign(new Scalar(item.value), item, as),
        ctx,
        onComment,
        onChompKeep,
      ) ?? "";
    const { value } = item;
    if (typeof value !== "string") return write({});
    if (blank(value) && (value.includes("\n") || item.type === Scalar.BLOCK_LITERAL))
      return write({ type: Scalar.QUOTE_DOUBLE });
    if (
      item.type === Scalar.BLOCK_LITERAL &&
      /\n[ \t]+$/.test(value) &&
      !onlyInQuotes(value) &&
      !ctx.implicitKey &&
      !ctx.inFlow
    ) {
      // With a character after them, the last line's spaces are text like any other. It goes again.
      return write({ value: `${value}.` }).slice(0, -1);
    }
    return write({});
  },
});

/** How a resource file is read to be written again, and written. */
const FILE_YAML = {
  version: "1.2",
  customTags: (tags: Tags): Tags =>
    tags.map((tag) =>
      typeof tag === "object" && tag.tag === "tag:yaml.org,2002:str" && !tag.collection
        ? text(tag)
        : tag,
    ),
} as const;

const YAML_OPTIONS = { ...FILE_YAML, lineWidth: 0 } as const;

/** The kind of a model. Its SQL is always a block in its file, so a line of SQL is a line of the file. */
export const MODEL_KIND = "model";

/**
 * A model's file, with its SQL written as a literal block (`sql: |`) however
 * short it is, so the file is one `modelPlace` can read lines from. Line
 * ends are written as `\n`: a `\r` would make the writer quote the SQL. SQL a
 * block cannot hold is written in quotes (`onlyInQuotes`), and is read from them.
 */
function modelFile(value: { body: unknown }): string {
  const body = value.body as { sql?: unknown; tests?: unknown };
  const lf = (text: string) => text.replace(/\r\n?/g, "\n");
  // A SQL test's SQL too (#629), so that a problem in it is said on its line.
  const tests = Array.isArray(body.tests)
    ? body.tests.map((test: unknown) =>
        test && typeof test === "object" && typeof (test as { sql?: unknown }).sql === "string"
          ? { ...test, sql: lf((test as { sql: string }).sql) }
          : test,
      )
    : undefined;
  const document = new Document(
    {
      ...value,
      body: {
        ...body,
        ...(typeof body.sql === "string" ? { sql: lf(body.sql) } : {}),
        ...(tests ? { tests } : {}),
      },
    },
    FILE_YAML,
  );
  const sql = document.getIn(["body", "sql"], true);
  if (isScalar(sql) && typeof sql.value === "string") sql.type = Scalar.BLOCK_LITERAL;
  (tests ?? []).forEach((_, index) => {
    const testSql = document.getIn(["body", "tests", index, "sql"], true);
    if (isScalar(testSql) && typeof testSql.value === "string") {
      testSql.type = Scalar.BLOCK_LITERAL;
    }
  });
  return document.toString(YAML_OPTIONS);
}

/**
 * Where a model's SQL is in its file, so that a problem the SQL check finds on
 * a line of the SQL is reported on the line of the file.
 *
 * The SQL must be a literal block, `sql: |` (or `|-`, `|+`, `|2`): only then is
 * line `k` of the SQL line `header + k` of the file, with the block's indent
 * before it. A folded (`>`), plain or quoted scalar joins or escapes lines, so
 * no line of the SQL maps to one of the file; it is refused, on the key's line.
 * The exception is SQL a block cannot hold, with a control character in it: it is
 * read from its quotes, and a problem in it is said on the key's line (`quoted`).
 */
export interface ModelPlace {
  /** The file, as it is to be named in a problem. */
  file: string;
  /** The line of the file (from 1) that holds the SQL's first line. 0 for a code model, which has no SQL. */
  line: number;
  /** How many characters come before a line of the SQL on its line of the file: the block's indent. */
  indent: number;
  /** Set when the SQL is in quotes, all of it on `line`: no line of it is a line of the file. */
  quoted?: true;
  /** The line of each field of the body, by its name, as `mergeKey` or `tests`; `""` is `body:`'s. */
  fields: Record<string, number>;
  /** Where each SQL test's SQL is, by the test's place in `tests`, when it is a block (#629). */
  tests?: Record<number, { line: number; indent: number }>;
}

/** Where on its file's line a place in a model's SQL, or a SQL test's, is. Lines and columns count from 1. */
export function fileAt(
  place: Pick<ModelPlace, "line" | "indent" | "quoted">,
  at: { line: number; column: number },
): { line: number; column: number } {
  if (place.quoted) return { line: place.line, column: 1 };
  return { line: place.line + at.line - 1, column: place.indent + at.column };
}

/**
 * Reads where a model file's SQL is. Gives the place; or the problem, when the
 * SQL is not a literal block; or nothing, when the file has no SQL as text to
 * place (what is wrong with it then is the schema's to say).
 */
export function modelPlace(
  file: string,
  content: string,
): { place: ModelPlace } | { problem: string } | undefined {
  const lineCounter = new LineCounter();
  const document = parseDocument(content, { version: "1.2", lineCounter });
  if (document.errors.length > 0) return undefined;
  const body = document.get("body", true);
  if (!isMap(body)) return undefined;
  const fields: Record<string, number> = {};
  const top = isMap(document.contents)
    ? document.contents.items.find((one) => isScalar(one.key) && one.key.value === "body")
    : undefined;
  if (top && isScalar(top.key) && top.key.range) {
    fields[""] = lineCounter.linePos(top.key.range[0]).line;
  }
  for (const one of body.items) {
    if (isScalar(one.key) && one.key.range) {
      fields[String(one.key.value)] = lineCounter.linePos(one.key.range[0]).line;
    }
  }
  const lines = content.split(/\r?\n/);
  // The header (`|`, `|-`, `|2`…) is on the line of the block's start; the SQL is on the lines after it.
  const blockAt = (block: Scalar & { value: string }) => {
    const header = lineCounter.linePos(block.range?.[0] ?? 0).line;
    const sqlLines = block.value.split("\n");
    const first = sqlLines.findIndex((line) => line !== "");
    const indent =
      first === -1 ? 0 : (lines[header + first]?.length ?? 0) - (sqlLines[first]?.length ?? 0);
    return { line: header + 1, indent: Math.max(0, indent) };
  };
  // Each SQL test's SQL, when it is a block: a problem in it is said on its line (#629).
  const tests: Record<number, { line: number; indent: number }> = {};
  const testList = body.get("tests", true);
  if (isSeq(testList)) {
    testList.items.forEach((item, index) => {
      if (!isMap(item)) return;
      const testSql = item.get("sql", true);
      if (isScalar(testSql) && typeof testSql.value === "string") {
        if (testSql.type === Scalar.BLOCK_LITERAL) {
          tests[index] = blockAt(testSql as Scalar & { value: string });
        }
      }
    });
  }
  const placed = Object.keys(tests).length > 0 ? { tests } : {};
  const pair = body.items.find((one) => isScalar(one.key) && one.key.value === "sql");
  // A code model has no SQL: its fields are placed, and there is no line of SQL to place.
  if (!pair) return { place: { file, line: 0, indent: 0, fields, ...placed } };
  const sql = pair.value;
  if (!isScalar(sql) || typeof sql.value !== "string") return undefined;
  if (sql.type !== Scalar.BLOCK_LITERAL) {
    const at = isScalar(pair.key) && pair.key.range ? pair.key.range[0] : (sql.range?.[0] ?? 0);
    const { line } = lineCounter.linePos(at);
    if (onlyInQuotes(sql.value)) {
      return { place: { file, line, indent: 0, quoted: true, fields, ...placed } };
    }
    return {
      problem: `${file}:${line}: Write the SQL as a block, \`sql: |\`, with the SQL on the lines below it, so that a problem in it is reported on its line.`,
    };
  }
  return {
    place: { file, ...blockAt(sql as Scalar & { value: string }), fields, ...placed },
  };
}

type Schema = {
  properties?: Record<string, Schema>;
  additionalProperties?: Schema | boolean;
  items?: Schema;
  oneOf?: Schema[];
};

/**
 * Puts an object's keys in the order its schema lists them, at every depth the
 * schema describes. Keys the schema does not name keep the order they came in,
 * after the named ones: the nodes of a flow stay as their author arranged them.
 */
function ordered(value: unknown, schema: Schema | undefined): unknown {
  // Own keys only, on both sides: a field may be named `__proto__` or `constructor` (#994).
  const names = (one: Schema | undefined, key: string) =>
    one?.properties !== undefined && Object.hasOwn(one.properties, key);
  if (Array.isArray(value)) return value.map((item) => ordered(item, schema?.items));
  if (value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  // One of several shapes: order by the one that names the most of the keys present.
  const shape =
    schema?.oneOf
      ?.map((option) => ({
        option,
        named: Object.keys(record).filter((key) => names(option, key)).length,
      }))
      .sort((a, b) => b.named - a.named)[0]?.option ?? schema;
  const named = Object.keys(shape?.properties ?? {}).filter((key) => Object.hasOwn(record, key));
  const rest = Object.keys(record).filter((key) => !names(shape, key));
  const extra =
    typeof shape?.additionalProperties === "object" ? shape.additionalProperties : undefined;
  return Object.fromEntries([
    ...named.map((key) => [key, ordered(record[key], shape?.properties?.[key])]),
    ...rest.map((key) => [key, ordered(record[key], extra)]),
  ]);
}

/** One resource's files: its YAML at `file`, and its source beside it when it has code. */
function renderOne(
  manifest: BundleManifest,
  kinds: readonly KindDefinition[],
  file: string,
  /** Whether the file has to say the path, because where it is kept does not. */
  saysPath: boolean,
): ResourceFile[] {
  // A page is its own file: nothing is put around it and nothing in it is reordered.
  if (manifest.kind === DOC_KIND) {
    return [{ path: file, content: String((manifest.body as { source?: unknown }).source ?? "") }];
  }
  const schema = kinds.find(
    (kind) => kind.kind === manifest.kind && kind.schemaVersion === manifest.schemaVersion,
  )?.body as Schema | undefined;
  const {
    source,
    entry: _entry,
    ...rest
  } = manifest.body as {
    source?: { language: string; code: string };
    entry?: unknown;
  };
  const code = carriesCode(manifest.kind, manifest.body);
  const body = code ? rest : { ...rest, ...(source ? { source } : {}) };
  const value = {
    // Said only when they say something: a file without them is written as it always was.
    ...(manifest.key !== undefined && manifest.key !== manifest.path ? { key: manifest.key } : {}),
    ...(saysPath ? { path: manifest.path } : {}),
    ...(manifest.title !== undefined ? { title: manifest.title } : {}),
    schemaVersion: manifest.schemaVersion,
    // A schema's fields are written in their order, which the file keeps: no `x-order`.
    body: ordered(withoutFieldOrder(body), schema),
  };
  const files: ResourceFile[] = [
    {
      path: file,
      content: manifest.kind === MODEL_KIND ? modelFile(value) : stringify(value, YAML_OPTIONS),
    },
  ];
  if (code && source) {
    const code = source.code.replace(/\r\n?/g, "\n");
    files.push({
      path: file.replace(/\.yaml$/, ".ts"),
      content: code.endsWith("\n") ? code : `${code}\n`,
    });
  }
  return files;
}

/**
 * The folders that hold only pages of documentation: at least one page, at any depth, and no
 * resource of another kind but folders' files. The file of such a folder is kept beside its pages,
 * under the docs root (decision 0031): `docs/guide/folder.yaml`. Every other folder's file is in
 * the resource folder: `inventory/folder.yaml`. Worked out from every resource of a workspace or a
 * repository, since one resource alone does not say what its folder holds.
 */
export function pagesOnlyFolders(
  resources: readonly { kind: string; path: string }[],
): ReadonlySet<string> {
  const pages = new Set<string>();
  const others = new Set<string>();
  for (const { kind, path } of resources) {
    if (kind === FOLDER_KIND || kind === PIPELINE_KIND || path.startsWith("core/")) continue;
    const parts = path.split("/");
    for (let at = 1; at < parts.length; at += 1) {
      (kind === DOC_KIND ? pages : others).add(parts.slice(0, at).join("/"));
    }
  }
  return new Set([...pages].filter((folder) => !others.has(folder)));
}

/**
 * The name of a resource's file, relative to the folder the console writes to:
 * `<path>.<kind>.yaml`; for a page of documentation `docs/<path>.md`; and for a folder's file
 * `<folder>/folder.yaml`, whose path is `<folder>/folder`, or `docs/<folder>/folder.yaml` beside
 * its pages when the folder is one of `pagesOnly` (`pagesOnlyFolders`). The folder `docs` and those
 * in it have their files there too, whatever they hold: `docs/guide/folder.yaml` is the file of the
 * folder of pages `guide`, so the folder `docs/guide` has `docs/docs/guide/folder.yaml` (#988). The one place that says
 * it, for the files written, the files looked for and the reference.
 */
export function resourceFileName(
  kind: string,
  path: string,
  pagesOnly: ReadonlySet<string> = new Set(),
): string {
  if (kind === DOC_KIND) return `docs/${path}.md`;
  if (kind === FOLDER_KIND) {
    const folder = folderOfFilePath(path);
    return folder !== undefined &&
      (pagesOnly.has(folder) || folder === "docs" || folder.startsWith("docs/"))
      ? `docs/${path}.yaml`
      : `${path}.yaml`;
  }
  return `${path}.${kind}.yaml`;
}

const byPath = (a: ResourceFile, b: ResourceFile) =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

/**
 * Writes manifests as files. `kinds` gives each kind's schema, which fixes the
 * order of keys. Files come back sorted by path.
 */
export function renderResourceFiles(
  manifests: readonly BundleManifest[],
  kinds: readonly KindDefinition[],
  /** The folders of pages only, of all the resources (`pagesOnlyFolders`). Left out, of these. */
  pagesOnly: ReadonlySet<string> = pagesOnlyFolders(manifests),
): ResourceFile[] {
  return (
    manifests
      // The platform's own nodes are added again on every compose. They are not the repository's.
      .filter((manifest) => !manifest.path.startsWith("core/"))
      .flatMap((manifest) =>
        renderOne(
          manifest,
          kinds,
          resourceFileName(manifest.kind, manifest.path, pagesOnly),
          false,
        ),
      )
      .sort(byPath)
  );
}

/**
 * Whether a file in the resource folder, by its path under it, is one a pull writes: a
 * resource's `.yaml` or `.ts`, or a page's Markdown under `docs/`. The inverse of the names
 * `renderResourceFiles` gives.
 */
export function isFolderResourceFile(file: string): boolean {
  return /\.(yaml|ts)$/.test(file) || (file.startsWith("docs/") && file.endsWith(".md"));
}

/** A resource's path from one of its files in the folder: the inverse of `renderResourceFiles`' names. */
export function resourceOfFile(file: string): string {
  if (file.startsWith("docs/") && file.endsWith(".md"))
    return file.slice("docs/".length, -".md".length);
  const named = folderFileOf(file);
  if (named !== undefined) {
    // A folder of pages keeps its file beside them.
    const folder = named.folder.startsWith("docs/")
      ? named.folder.slice("docs/".length)
      : named.folder;
    return folderFilePath(folder);
  }
  return file.replace(/\.[a-z_]+\.(yaml|ts)$/, "");
}

/**
 * The path a file's place gives its resource: what is left of its name under
 * the longest root that holds it. None when it is under no root, or when what
 * is left is not written as a path is.
 */
function pathFromPlace(
  stem: string,
  places: Pick<RepositoryPlaces, "folder" | "roots">,
): string | undefined {
  const root = rootHolding(stem, places);
  const inside = root === undefined ? undefined : stem.slice(root.length + 1);
  return inside !== undefined && new RegExp(PATH_PATTERN).test(inside) ? inside : undefined;
}

/**
 * The manifest as it stands, or without its `source` when that file is not one a build could
 * have found in the repository (`isSourceFile`): a resource stored before the rule, which is
 * then the console's file like any other.
 */
export function withRepositorySource(manifest: BundleManifest): BundleManifest {
  if (!manifest.source || isSourceFile(manifest.source.file)) return manifest;
  const { source: _source, ...rest } = manifest;
  return rest;
}

/** Where a repository's files are: the console's folder, and what `volvel.yaml` says of the rest. */
export interface RepositoryPlaces {
  /** The folder the console writes to. */
  folder: string;
  roots?: readonly string[] | undefined;
  /** The folders of pages, as `docsRoots` gives them. Left out, the one inside `folder`. */
  docs?: readonly string[] | undefined;
  /** The folders left unread. */
  ignore?: readonly string[] | undefined;
  /** The folders of pages only (`pagesOnlyFolders`): a new file of one is kept beside its pages. */
  pagesOnly?: ReadonlySet<string> | undefined;
}

/** Whether a folder is one no build reads by its name: `build`, `.github`, or one inside such a folder. */
const neverRead = (folder: string) =>
  folder.split("/").some((name) => name.startsWith(".") || NOT_THE_REPOSITORY.has(name));

/**
 * Whether a file is where nothing reads it: in a folder that `ignore` names, or in a console's
 * folder that is never read. A console folder named `build` inside it is not said here (#962).
 */
const leftUnread = (file: string, { folder, ignore = [] }: RepositoryPlaces) =>
  holding(file, ignore) !== undefined || (file.startsWith(`${folder}/`) && neverRead(folder));

/**
 * Where the console keeps a new file of a resource, from the repository's root. The rule (#1113):
 * it is the first of the places the file can go that is read back as the same resource.
 *
 * - A page goes in a folder of pages: `docs` in the console's folder when it is one, else the
 *   first of them.
 * - A folder's file goes in the console's folder, then beside the pages, then under a root; beside
 *   the pages first for a folder of pages only. `docs/guide/folder.yaml` in the console's folder is
 *   the file of the folder of pages `guide`, and never of the folder `docs/guide` (#988).
 * - Any other file goes in the console's folder, and says its path when its place does not.
 *
 * When there is no such place, it is the usual one, which nothing reads as the resource: a push
 * asks (`notReadBack`), and refuses it.
 */
export function newFileOf(
  { kind, path }: { kind: string; path: string },
  places: RepositoryPlaces,
): string {
  const { folder, roots = [], docs = docsRoots(undefined, folder), pagesOnly } = places;
  const home = `${folder}/docs`;
  const pages = [...(docs.includes(home) ? [home] : []), ...docs];
  const holds = kind === FOLDER_KIND ? folderOfFilePath(path) : undefined;
  if (kind !== DOC_KIND && holds === undefined) {
    return `${folder}/${resourceFileName(kind, path)}`;
  }
  const ofPages = holds === undefined || pagesOnly?.has(holds) === true;
  const under =
    holds === undefined
      ? pages
      : ofPages
        ? [...pages, folder, ...roots]
        : [folder, ...pages, ...roots];
  const name = holds === undefined ? `${path}.md` : `${path}.yaml`;
  const found = under.find((one) => {
    const file = `${one}/${name}`;
    // A folder outside the repository, or one no build reads, holds nothing.
    if (leftUnread(file, places)) return false;
    if (one !== folder && one !== home && !isSourceFile(`${one}/${FOLDER_FILE}`)) return false;
    return holds === undefined
      ? docStem(file, docs) === path
      : placedFolder(`${one}/${holds}`, docs, places) === holds;
  });
  return `${found ?? (ofPages ? home : folder)}/${name}`;
}

/**
 * Of files written for resources, those that are not read back as the same resource (#1113): `read`
 * is what the repository then says (`parseRepositoryFiles`). Whoever asks refuses to write them, or
 * says so: what is not read back is taken as removed, and a person's work with it (#990).
 */
export function notReadBack(
  written: readonly { file: string; path: string }[],
  read: { manifests: readonly BundleManifest[]; files: ReadonlyMap<string, string> },
  places: RepositoryPlaces,
): string[] {
  const at = new Map(
    read.manifests.map((one) => [read.files.get(one.key ?? one.path), one.path] as const),
  );
  return written
    .filter(
      ({ file, path }) =>
        leftUnread(file, places) || at.get(file.replace(/\.ts$/, ".yaml")) !== path,
    )
    .map(({ file }) => file);
}

/** The first five of a list, and how many more there are. */
export const firstOf = (list: readonly string[]): string =>
  list.length > 5 ? `${list.slice(0, 5).join(", ")} and ${list.length - 5} more` : list.join(", ");

/**
 * What to change so that files that nothing reads are read: the entry of `ignore` that covers them,
 * the folder whose name no build reads, or else the lists in general. `config` is how the reader
 * finds `volvel.yaml`.
 */
export function howToRead(
  files: readonly string[],
  places: RepositoryPlaces,
  config = REPOSITORY_CONFIG,
): string {
  const { folder, ignore = [], docs = docsRoots(undefined, folder) } = places;
  const within = (path: string, one: string) => path.startsWith(`${one}/`);
  const covers = ignore.filter((one) => files.some((file) => within(file, one)));
  // Another folder in the console is a way out only for a part of where the console keeps its files.
  const movable = covers.every(
    (one) => within(one, folder) && !docs.some((root) => root === one || within(root, one)),
  );
  const isNever = (file: string) =>
    !neverRead(folder) &&
    within(file, folder) &&
    file.split("/").slice(folder.split("/").length, -1).some(neverRead);
  const unnamed = files.filter(
    (file) =>
      !isNever(file) &&
      !covers.some((one) => within(file, one)) &&
      !(neverRead(folder) && within(file, folder)),
  );
  const [it, its] = covers.length > 1 ? ["them", "their"] : ["it", "its"];
  return [
    ...(covers.length > 0
      ? [
          `The list ignore: in ${config} names ${firstOf(covers)}. Take ${it} out of that list${movable ? `, or move ${its} resources to another folder in the console` : ""}.`,
        ]
      : []),
    ...(files.some(isNever)
      ? [
          "Volvel never reads a folder named build, dist or node_modules. Rename the folder in the console.",
        ]
      : []),
    ...(neverRead(folder) && files.some((file) => within(file, folder))
      ? [`Volvel never reads the folder ${folder}. Give resources: in ${config} another folder.`]
      : []),
    ...(unnamed.length > 0
      ? [
          `Change roots, docs, ignore or resources in ${config}, so that Volvel reads the folder of each file.`,
        ]
      : []),
  ].join(" ");
}

/**
 * Where a resource's YAML file is kept in a repository, from the repository's
 * root: where it was found, or where the console keeps a new one.
 */
export function fileOf(manifest: BundleManifest, places: RepositoryPlaces): string {
  // A file kept anywhere is kept inside the repository: a path that leads out is not its file.
  const found =
    manifest.source && !manifest.source.generated && isSourceFile(manifest.source.file)
      ? manifest.source.file
      : undefined;
  if (manifest.kind === DOC_KIND) {
    return found?.endsWith(".md") ? found : newFileOf(manifest, places);
  }
  if (manifest.kind === FOLDER_KIND && found !== undefined) {
    // A pipeline.yaml found there is written as the folder.yaml beside it, which replaces it.
    const named = folderFileOf(found);
    if (named !== undefined)
      return named.legacy ? `${found.slice(0, -PIPELINE_FILE.length)}${FOLDER_FILE}` : found;
  }
  const named = `.${manifest.kind}.yaml`;
  return found?.endsWith(named) ? found : newFileOf(manifest, places);
}

/**
 * Where a file goes when its resource is renamed. A file named for the path
 * moves with it, in the folder it was in; one that says its path stays where
 * it is, and says the new one.
 */
export function movedFile(file: string, kind: string, from: string, to: string): string {
  if (kind === DOC_KIND) {
    // A page has no way to say its path, so its file always moves with it.
    const page = `/${from}.md`;
    return file.endsWith(page) ? `${file.slice(0, -page.length)}/${to}.md` : file;
  }
  if (kind === FOLDER_KIND) {
    // A folder's file is in its folder, and moves with it. A pipeline.yaml becomes a folder.yaml.
    const was = folderOfFilePath(from);
    const now = folderOfFilePath(to);
    if (was === undefined || now === undefined) return file;
    for (const name of [FOLDER_FILE, PIPELINE_FILE]) {
      if (file === `${was}/${name}`) return `${now}/${FOLDER_FILE}`;
      const named = `/${was}/${name}`;
      if (file.endsWith(named)) return `${file.slice(0, -named.length)}/${now}/${FOLDER_FILE}`;
    }
    return file;
  }
  const named = `/${from}.${kind}.yaml`;
  return file.endsWith(named) ? `${file.slice(0, -named.length)}/${to}.${kind}.yaml` : file;
}

/**
 * Whether two versions of a resource's file say the same thing, however each
 * is written: comments, the order of keys and the quoting are the author's.
 */
export function sameResourceFile(path: string, a: string, b: string): boolean {
  if (a === b) return true;
  // A page is its text: the same but for how its lines end is the same.
  if (path.endsWith(".md")) return a.replace(/\r\n?/g, "\n") === b.replace(/\r\n?/g, "\n");
  if (!path.endsWith(".yaml")) return false;
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, sorted((value as Record<string, unknown>)[key])]),
          )
        : value;
  try {
    const [one, other] = [a, b].map((text) =>
      JSON.stringify(sorted(parse(text, { version: "1.2" }))),
    );
    return one === other;
  } catch {
    return false;
  }
}

/**
 * Writes what `next` says into the file as its author wrote it: the comments, the
 * order of keys, the quoting and the blank lines of `written` stay wherever what
 * they sit beside is still there, and only what is said differently is changed.
 * A key that is new goes where `next` has it among the keys already there.
 *
 * The result is read back before it is given. If it does not say exactly what
 * `next` says, or `written` cannot be read, `next` is given as it is: a file in
 * the console's own form is always right, and keeping a comment is never worth
 * a file that says something else.
 */
export function ontoWritten(written: string, next: string): string {
  if (written === next) return next;
  try {
    const document = parseDocument(written, FILE_YAML);
    const value = parse(next, { version: "1.2" });
    if (document.errors.length > 0 || !isMap(document.contents)) return next;
    document.contents = lay(document, document.contents, value, true) as typeof document.contents;
    // `[a, b]` or `[ a, b ]`: written back with the spacing the author used.
    const result = document.toString({
      ...YAML_OPTIONS,
      flowCollectionPadding: /[[{] \S/.test(written),
    });
    // SQL new to the file, or in another form there, would not be the block a model's file needs.
    const refused = (text: string) => "problem" in (modelPlace("", text) ?? {});
    return sameResourceFile("it.yaml", result, next) && (refused(next) || !refused(result))
      ? result
      : next;
  } catch {
    return next;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

type Commented = { commentBefore?: string | null; spaceBefore?: boolean };
const commentOf = (key: unknown): Commented | undefined =>
  key !== null && typeof key === "object" ? (key as Commented) : undefined;

/**
 * Makes a node say `value`, changing as little of it as that takes.
 *
 * A comment above the first key of a file is the file's heading, and is kept on
 * whatever key comes first. Inside, a comment above a map's first key is about
 * that key: it leaves with the key, and stays with it when another goes before.
 */
function lay(document: Document, node: unknown, value: unknown, top = false): Node {
  if (isMap(node) && isRecord(value)) {
    const wanted = Object.keys(value);
    const nameOf = (pair: { key: unknown }) =>
      String(isScalar(pair.key) ? pair.key.value : pair.key);
    const first = node.items[0];
    node.items = node.items.filter((pair) => wanted.includes(nameOf(pair)));
    if (first && node.items[0] !== first) {
      const heading = commentOf(first.key)?.commentBefore;
      const next = commentOf(node.items[0]?.key);
      if (top && heading && next && !next.commentBefore) next.commentBefore = heading;
      if (!top) node.commentBefore = null;
    }
    for (const pair of node.items) pair.value = lay(document, pair.value, value[nameOf(pair)]);
    for (const [index, name] of wanted.entries()) {
      if (node.items.some((pair) => nameOf(pair) === name)) continue;
      // Before the first key already there that comes after it in what is to be said.
      const later = new Set(wanted.slice(index + 1));
      const at = node.items.findIndex((pair) => later.has(nameOf(pair)));
      const pair = document.createPair(name, value[name]);
      if (at === 0) {
        const was = commentOf(node.items[0]?.key);
        const now = commentOf(pair.key);
        if (top && was?.commentBefore && now) {
          now.commentBefore = was.commentBefore;
          was.commentBefore = null;
        } else if (!top && node.commentBefore && was) {
          was.commentBefore = node.commentBefore;
          node.commentBefore = null;
        }
      }
      node.items.splice(at === -1 ? node.items.length : at, 0, pair as (typeof node.items)[0]);
    }
    return node;
  }
  if (isSeq(node) && Array.isArray(value)) {
    node.items = value.map((item, index) =>
      index < node.items.length
        ? lay(document, node.items[index], item)
        : document.createNode(item),
    );
    return node;
  }
  if (isScalar(node) && (value === null || typeof value !== "object")) {
    if (node.value === value) return node;
    if (typeof node.value === typeof value && value !== null) {
      node.value = value;
      return node;
    }
  }
  // Another shape altogether: written afresh, under the comment the old one had.
  const fresh = document.createNode(value) as Node;
  const old = node as Partial<Pick<Node, "comment" | "commentBefore">> | null | undefined;
  if (old?.commentBefore) fresh.commentBefore = old.commentBefore;
  if (old?.comment) fresh.comment = old.comment;
  return fresh;
}

/**
 * Writes manifests as the files a repository keeps, each where it was found,
 * and in `folder` when it was made in the console. Paths are from the
 * repository's root. A file says its `path` only when its place does not.
 */
export function renderRepositoryFiles(
  manifests: readonly BundleManifest[],
  kinds: readonly KindDefinition[],
  /** `pagesOnly` is worked out from all the resources (`pagesOnlyFolders`). Left out, from these. */
  options: RepositoryPlaces & { roots: readonly string[] },
): ResourceFile[] {
  const pagesOnly = options.pagesOnly ?? pagesOnlyFolders(manifests);
  return manifests
    .filter((manifest) => !manifest.path.startsWith("core/"))
    .flatMap((manifest) => {
      const file = fileOf(manifest, { ...options, pagesOnly });
      // A folder's file says no path: where it is says it, under a root or a docs root.
      if (manifest.kind === DOC_KIND || manifest.kind === FOLDER_KIND) {
        return renderOne(manifest, kinds, file, false);
      }
      const stem = file.slice(0, -`.${manifest.kind}.yaml`.length);
      return renderOne(manifest, kinds, file, pathFromPlace(stem, options) !== manifest.path);
    })
    .sort(byPath);
}

const FILE_NAME = /^(.+)\.([a-z][a-z0-9_]*)\.(yaml|ts)$/;

export interface ParsedResources {
  manifests: BundleManifest[];
  /** What is wrong, each naming its file. Manifests with a problem are left out. */
  problems: string[];
  /** What is read, and is to be changed: a `pipeline.yaml`, now a `folder.yaml`. */
  warnings?: string[];
}

/**
 * Reads files back into manifests, marked console-managed. It checks only what
 * the files themselves can get wrong: names, YAML, and source without a
 * resource. Whether each body is valid for its kind is checked with the rest
 * of the bundle.
 */
export function parseResourceFiles(files: readonly ResourceFile[]): ParsedResources {
  const problems: string[] = [];
  const yaml = new Map<string, Located>();
  const sources = new Map<string, ResourceFile>();
  const pathPattern = new RegExp(PATH_PATTERN);
  const kindPattern = new RegExp(KIND_PATTERN);

  // By file, as YAML files are kept: a file given twice is one file, and the later one is it.
  const pages = new Map<string, Page>();
  const { folderFile, warnings } = folderFiles(problems, yaml);
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    const page = docStem(file.path, ["docs"]);
    if (page !== undefined) {
      pages.set(file.path, { file, path: page });
      continue;
    }
    const named = folderFileOf(file.path);
    if (named !== undefined) {
      // A folder of pages keeps its file beside them, under `docs`.
      const folder =
        named.folder === "docs"
          ? ""
          : named.folder.startsWith("docs/")
            ? named.folder.slice("docs/".length)
            : named.folder;
      folderFile(file, named, folder);
      continue;
    }
    const match = FILE_NAME.exec(file.path);
    if (!match) {
      problems.push(`${file.path}: is not named <path>.<kind>.yaml or <path>.<kind>.ts.`);
      continue;
    }
    const [, resource = "", kind = "", extension] = match;
    if (kind === FOLDER_KIND || kind === PIPELINE_KIND) {
      problems.push(misnamedFolder(file.path, resource));
      continue;
    }
    if (!pathPattern.test(resource) || !kindPattern.test(kind)) {
      problems.push(
        `${file.path}: "${resource}" is not a resource path. Use lowercase letters, digits, hyphens and underscores, in folders.`,
      );
      continue;
    }
    if (extension === "ts") sources.set(`${resource}.${kind}`, file);
    else yaml.set(`${resource}.${kind}`, { ...file, resource, kind, stem: `${resource}.${kind}` });
  }
  return { ...read(yaml, sources, problems, { pages: [...pages.values()] }), warnings };
}

/**
 * Takes folders' files as they are found, into `yaml`: each is the resource `<folder>/folder`
 * of the folder it is in (decision 0031). One at the top is refused, as is a folder with a
 * `folder.yaml` and a `pipeline.yaml`. A `pipeline.yaml` is read with a warning.
 */
function folderFiles(problems: string[], yaml: Map<string, Located>) {
  const warnings: string[] = [];
  const pathPattern = new RegExp(PATH_PATTERN);
  /** The folder files found, by the folder they are in: one of each name is allowed. */
  const found = new Map<string, Set<boolean>>();
  const folderFile = (
    file: ResourceFile,
    named: { folder: string; legacy: boolean },
    /** The folder it names, from its place. `""` at the top. Undefined when its place gives none. */
    folder: string | undefined,
    resource = folder,
  ) => {
    if (folder === "") {
      problems.push(topFolder(file.path));
      return;
    }
    const path = resource === undefined ? undefined : folderFilePath(resource);
    if (path !== undefined && !pathPattern.test(path)) {
      problems.push(
        `${file.path}: "${resource}" is not a resource path. Use lowercase letters, digits, hyphens and underscores, in folders.`,
      );
      return;
    }
    const names = found.get(named.folder) ?? new Set<boolean>();
    names.add(named.legacy);
    found.set(named.folder, names);
    if (names.size === 2) {
      problems.push(bothFolderFiles(named.folder));
      return;
    }
    if (named.legacy) warnings.push(renamedPipeline(file.path));
    const stem = file.path.slice(0, -".yaml".length);
    yaml.set(stem, { ...file, resource: path, kind: FOLDER_KIND, stem });
  };
  return { folderFile, warnings };
}

/** A page's file, and the path its place gives it. */
interface Page {
  file: ResourceFile;
  path: string;
}

/** A resource's YAML file, with the path its place gives it, if its place gives one. */
type Located = ResourceFile & {
  /** The path the file's place gives the resource. None when it is outside every root. */
  resource: string | undefined;
  kind: string;
  /** The file's name without its extension: its source is beside it under the same name. */
  stem: string;
};

/** A number as JSON writes one: YAML has others, such as `0x1F`. */
const DECIMAL = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;

/**
 * The numbers in the defaults of a table's `json` columns that reading the file changed, because
 * they have more digits than a double holds (#1160). Every new row would get another number.
 */
function longDefaults(content: string, body: object): string[] {
  const { columns } = body as { columns?: Record<string, { type?: unknown; default?: unknown }> };
  const json = Object.entries(columns ?? {}).filter(
    ([, column]) => column?.type === "json" && column.default !== undefined,
  );
  if (json.length === 0) return [];
  const document = parseDocument(content, { version: "1.2" });
  return json.flatMap(([name]) => {
    const found: string[] = [];
    visit(document.getIn(["body", "columns", name, "default"], true) as Node, {
      Scalar(_key, { value, source }) {
        if (typeof value === "number" && source && DECIMAL.test(source) && isRounded(source)) {
          found.push(
            `body/columns/${name}/default has the number ${source}, which has too many digits for a JSON number. Put it in quotes to keep it as text.`,
          );
        }
      },
    });
    return found;
  });
}

/**
 * Reads located files into manifests. A file may say beside its body: `key`,
 * the resource's identity when that is not its path; `path`, when the file is
 * kept somewhere that is not the path; and `title`.
 */
function read(
  yaml: Map<string, Located>,
  sources: Map<string, ResourceFile>,
  problems: string[],
  options: {
    roots?: readonly string[];
    note?: (manifest: BundleManifest, file: Located) => void;
    /** Pages of documentation, read after everything else and held to the same rules of path and key. */
    pages?: readonly Page[];
    notePage?: (manifest: BundleManifest, file: ResourceFile) => void;
  } = {},
): ParsedResources {
  const pathPattern = new RegExp(PATH_PATTERN);
  const manifests: BundleManifest[] = [];
  const seen = new Map<string, string>();
  const keys = new Map<string, string>();
  /** The models read as SQL models: a `.ts` beside one is said to be in the wrong place. */
  const sqlModels = new Set<string>();
  for (const [, file] of yaml) {
    let document: unknown;
    try {
      document = parse(file.content, { version: "1.2" });
    } catch (error) {
      problems.push(`${file.path}: is not valid YAML. ${(error as Error).message.split("\n")[0]}`);
      continue;
    }
    const {
      key,
      path: said,
      title,
      schemaVersion,
      body,
      ...unknown
    } = (document ?? {}) as {
      key?: unknown;
      path?: unknown;
      title?: unknown;
      schemaVersion?: unknown;
      body?: unknown;
    };
    if (!Number.isInteger(schemaVersion) || (schemaVersion as number) < 1) {
      problems.push(`${file.path}: needs a schemaVersion, a whole number from 1.`);
      continue;
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      problems.push(`${file.path}: needs a body.`);
      continue;
    }
    const long = file.kind === "table" ? longDefaults(file.content, body) : [];
    if (long.length > 0) {
      problems.push(...long.map((problem) => `${file.path}: ${problem}`));
      continue;
    }
    if (Object.keys(unknown).length > 0) {
      problems.push(
        `${file.path}: has keys other than key, path, title, schemaVersion and body: ${Object.keys(unknown).join(", ")}.`,
      );
      continue;
    }
    for (const [name, value] of [
      ["key", key],
      ["path", said],
    ] as const) {
      if (value !== undefined && (typeof value !== "string" || !pathPattern.test(value))) {
        problems.push(
          `${file.path}: its ${name} is written as a path is: lowercase letters, digits, hyphens and underscores, in folders.`,
        );
      }
    }
    if (
      (key !== undefined && (typeof key !== "string" || !pathPattern.test(key))) ||
      (said !== undefined && (typeof said !== "string" || !pathPattern.test(said)))
    ) {
      continue;
    }
    if (title !== undefined && (typeof title !== "string" || title.trim() === "")) {
      problems.push(`${file.path}: its title must be text.`);
      continue;
    }
    if (file.kind === FOLDER_KIND && said !== undefined && said !== file.resource) {
      const elsewhere = folderOfFilePath(said as string) ?? (said as string);
      problems.push(
        `${file.path}: a folder's file is named by the folder it is in, and says no path of its own. Move the file to ${elsewhere}/${FOLDER_FILE}.`,
      );
      continue;
    }
    const resource = (said as string | undefined) ?? file.resource;
    if (resource === undefined) {
      problems.push(
        `${file.path}: is outside every folder that gives a resource its path (${(options.roots ?? []).join(", ")}). Say its path in the file, as path: <path>, or keep it under one of them.`,
      );
      continue;
    }
    const identity = (key as string | undefined) ?? resource;
    // Paths are unique across kinds, in files as in a workspace.
    const other = seen.get(resource);
    if (other) {
      problems.push(`${file.path}: the path ${resource} is already used by ${other}.`);
      continue;
    }
    seen.set(resource, file.path);
    const sameKey = keys.get(identity);
    if (sameKey) {
      problems.push(
        `${file.path}: the key ${identity} is already the key of ${sameKey}. A key belongs to one resource.`,
      );
      continue;
    }
    keys.set(identity, file.path);

    const source = sources.get(file.stem);
    const code = carriesCode(file.kind, body);
    if (file.kind === MODEL_KIND && !code) sqlModels.add(file.stem);
    if (code && !source) {
      problems.push(`${file.path}: needs its source beside it, as ${file.stem}.ts.`);
      continue;
    }
    if (code && ("entry" in body || "source" in body)) {
      problems.push(`${file.path}: must not set entry or source. The source is ${file.stem}.ts.`);
      continue;
    }
    if (file.kind === MODEL_KIND) {
      const placed = modelPlace(file.path, file.content);
      if (placed && "problem" in placed) {
        problems.push(placed.problem);
        continue;
      }
    }
    const manifest: BundleManifest = {
      kind: file.kind,
      schemaVersion: schemaVersion as number,
      path: resource,
      ...(identity !== resource ? { key: identity } : {}),
      ...(title !== undefined ? { title: title as string } : {}),
      ownership: "ui",
      body: {
        ...(body as Record<string, unknown>),
        ...(code
          ? {
              // Named by the key, so that moving the resource leaves its code as it is.
              entry: entryFor(file.kind, identity),
              source: { language: "typescript", code: (source as ResourceFile).content },
            }
          : {}),
      },
    };
    options.note?.(manifest, file);
    manifests.push(manifest);
  }
  for (const [stem, file] of sources) {
    const kind = stem.split(".").at(-1) as string;
    if (!yaml.has(stem)) problems.push(`${file.path}: has no ${stem}.yaml beside it.`);
    else if (kind === "model" && sqlModels.has(stem)) {
      problems.push(
        `${file.path}: is code beside a SQL model. A code model says \`language: typescript\` in ${yaml.get(stem)?.path}, and has no \`sql\`.`,
      );
    } else if (!MAY_HAVE_CODE.has(kind)) problems.push(`${file.path}: a ${kind} has no source.`);
  }
  for (const { file, path } of options.pages ?? []) {
    if (!pathPattern.test(path)) {
      problems.push(
        `${file.path}: a page's name and its folders are written in lowercase letters, digits, hyphens and underscores. Rename the file: nothing renames it for you.`,
      );
      continue;
    }
    const manifest = docManifest(path, file.content);
    const other = seen.get(path);
    if (other) {
      problems.push(`${file.path}: the path ${path} is already used by ${other}.`);
      continue;
    }
    seen.set(path, file.path);
    const identity = manifest.key ?? path;
    const sameKey = keys.get(identity);
    if (sameKey) {
      problems.push(
        `${file.path}: the key ${identity} is already the key of ${sameKey}. A key belongs to one resource.`,
      );
      continue;
    }
    keys.set(identity, file.path);
    options.notePage?.(manifest, file);
    manifests.push(manifest);
  }
  return { manifests, problems };
}

/** Folders that are never a repository's own: nothing in them is a resource. */

/** What a repository says about where its resource files are. All of it is optional. */
export interface RepositoryConfig {
  /**
   * Folders whose inside gives a resource its path: under `src`, the file
   * `src/lending/items.table.yaml` is the table `lending/items`. The folder
   * the console writes to is always one.
   */
  roots: string[];
  /** Folders to leave unread, beside those never read: `node_modules`, `dist`, `build`, and any whose name starts with a dot. */
  ignore: string[];
  /**
   * Folders of pages of documentation: under `handbook`, the file
   * `handbook/support/refunds.md` is the page `support/refunds`. When none is
   * named, the one folder of pages is `docs` inside the folder the console writes to.
   */
  docs: string[];
  /** The file that exports every resource defined in code. Left out: `src/index.ts`. A flag of the command wins. */
  entry?: string;
  /** The folder the console writes its resources to. Left out: `platform`. A flag of the command wins. */
  resources?: string;
}

/** The name of the file at a repository's root that says where its resource files are. */
export const REPOSITORY_CONFIG = "volvel.yaml";

/** The most folders one list of `volvel.yaml` has. */
const MAX_LISTED = 1000;

/** Reads `volvel.yaml`. A repository without one keeps its resource files in the one folder. */
export function parseRepositoryConfig(text: string | undefined): {
  config: RepositoryConfig;
  problems: string[];
} {
  const config: RepositoryConfig = { roots: [], ignore: [], docs: [] };
  if (text === undefined) return { config, problems: [] };
  let document: unknown;
  try {
    document = parse(text, { version: "1.2" });
  } catch (error) {
    return {
      config,
      problems: [
        `${REPOSITORY_CONFIG}: is not valid YAML. ${(error as Error).message.split("\n")[0]}`,
      ],
    };
  }
  const problems: string[] = [];
  const { roots, ignore, docs, entry, resources, ...unknown } = (document ?? {}) as {
    roots?: unknown;
    ignore?: unknown;
    docs?: unknown;
    entry?: unknown;
    resources?: unknown;
  };
  if (Object.keys(unknown).length > 0) {
    problems.push(
      `${REPOSITORY_CONFIG}: has keys other than roots, ignore, docs, entry and resources: ${Object.keys(unknown).join(", ")}.`,
    );
  }
  for (const [name, value] of [
    ["roots", roots],
    ["ignore", ignore],
    ["docs", docs],
  ] as const) {
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.some((one) => typeof one !== "string" || one === "")) {
      problems.push(`${REPOSITORY_CONFIG}: ${name} is a list of folders.`);
      continue;
    }
    if (value.length > MAX_LISTED) {
      problems.push(
        `${REPOSITORY_CONFIG}: ${name} lists ${value.length} folders, and can list at most ${MAX_LISTED}. Name a folder that holds several of them instead.`,
      );
      continue;
    }
    config[name] = [
      ...new Set((value as string[]).map((one) => trimTrailingSlashes(one.replace(/^\.?\/+/, "")))),
    ];
  }
  for (const [name, value] of [
    ["entry", entry],
    ["resources", resources],
  ] as const) {
    if (value === undefined) continue;
    if (typeof value !== "string" || value.trim() === "") {
      problems.push(`${REPOSITORY_CONFIG}: ${name} is one path, as text.`);
      continue;
    }
    const path = trimTrailingSlashes(value.trim().replace(/^\.?\/+/, ""));
    // The CLI builds from it and git sync writes to it: neither may leave the repository.
    if (!isRepositoryPath(path)) {
      problems.push(
        `${REPOSITORY_CONFIG}: ${name} must be a path inside the repository, with \`/\` between its folders. It cannot use \`..\` to leave the repository.`,
      );
      continue;
    }
    config[name] = path;
  }
  return { config, problems };
}

/** Whether a folder is left unread, by its path from the repository's root. */
export function ignoredFolder(path: string, config: RepositoryConfig): boolean {
  const name = path.split("/").at(-1) ?? "";
  if (name.startsWith(".") || NOT_THE_REPOSITORY.has(name)) return true;
  return holding(path, config.ignore, true) !== undefined;
}

/**
 * Whether a file could be a resource's, by its name alone: `<name>.<kind>.yaml`
 * for a kind there is, or the `.ts` beside such a file for a kind that has
 * code. So `vite.config.ts` and `orders.test.ts` are nobody's.
 */
export function isResourceFile(
  path: string,
  kinds: ReadonlySet<string>,
  /** The folders of pages. A Markdown file under one is a page; anywhere else it is nobody's. */
  docs: readonly string[] = [],
): boolean {
  if (docStem(path, docs) !== undefined) return true;
  if (folderFileOf(path) !== undefined) return kinds.has(FOLDER_KIND);
  const match = FILE_NAME.exec(path);
  if (!match) return false;
  const [, , kind = "", extension] = match;
  return kinds.has(kind) && (extension === "yaml" || MAY_HAVE_CODE.has(kind));
}

/**
 * Whether a problem says a source has no resource file beside it (`<path>: has no <stem>.yaml
 * beside it.`), on its last line.
 */
export function saysNothingBeside(problem: string): boolean {
  return lastLineHas(problem, ": has no ", " beside it.");
}

/**
 * Reads resource files kept anywhere in a repository. Each file's path from the
 * repository's root is given. A file under a root gets its path from where it
 * is, under the longest root that holds it; a file anywhere may say its `path`.
 *
 * `folder` is where the console writes. A resource whose file is not where the
 * console would have written it is given `source`, so that whoever changes it
 * next writes it back where it was found.
 */
export function parseRepositoryFiles(
  files: readonly ResourceFile[],
  options: {
    folder: string;
    roots: readonly string[];
    kinds: ReadonlySet<string>;
    /** The folders of pages, as `docsRoots` gives them. Left out, the one inside `folder`. */
    docs?: readonly string[];
  },
): ParsedResources & { files: Map<string, string> } {
  const docs = options.docs ?? docsRoots(undefined, options.folder);
  // By file, as YAML files are kept: a file given twice is one file, and the later one is it.
  const pages = new Map<string, Page>();
  const roots = [...new Set([options.folder, ...options.roots])].sort(
    (a, b) => b.length - a.length,
  );
  const problems: string[] = [];
  const yaml = new Map<string, Located>();
  const sources = new Map<string, ResourceFile>();
  const { folderFile, warnings } = folderFiles(problems, yaml);
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    const page = docStem(file.path, docs);
    if (page !== undefined) {
      if (options.kinds.has(DOC_KIND)) pages.set(file.path, { file, path: page });
      continue;
    }
    if (!isResourceFile(file.path, options.kinds)) continue;
    const named = folderFileOf(file.path);
    if (named !== undefined) {
      const folder = placedFolder(named.folder, docs, options);
      // A file of that name outside every root is somebody else's: a CI system's, say.
      if (folder !== undefined) folderFile(file, named, folder);
      continue;
    }
    const [, stem = "", kind = "", extension] = FILE_NAME.exec(file.path) as RegExpExecArray;
    if (kind === FOLDER_KIND) {
      problems.push(misnamedFolder(file.path, stem));
      continue;
    }
    const name = `${stem}.${kind}`;
    if (extension === "ts") {
      sources.set(name, file);
      continue;
    }
    // A folder whose name is no part of a path: the file has to say its path itself.
    const resource = pathFromPlace(stem, options);
    yaml.set(name, { ...file, resource, kind, stem: name });
  }
  const found = new Map<string, string>();
  const folderFilesRead = new Map<BundleManifest, string>();
  const parsed = read(yaml, sources, problems, {
    roots,
    pages: [...pages.values()],
    notePage: (manifest, file) => {
      found.set(manifest.key ?? manifest.path, file.path);
      // Kept where the console would not have written it: it is the repository's to change.
      if (file.path !== `${options.folder}/${resourceFileName(manifest.kind, manifest.path)}`) {
        manifest.source = { file: file.path, generated: false };
      }
    },
    note: (manifest, file) => {
      found.set(manifest.key ?? manifest.path, file.path);
      // A pipeline.yaml where the console writes is written back as the folder.yaml it becomes.
      const asRead =
        manifest.kind === FOLDER_KIND && file.path.endsWith(`/${PIPELINE_FILE}`)
          ? `${file.path.slice(0, -PIPELINE_FILE.length)}${FOLDER_FILE}`
          : file.path;
      // Where a folder's file goes depends on all that its folder holds: it is settled below.
      if (manifest.kind === FOLDER_KIND) folderFilesRead.set(manifest, asRead);
      else if (asRead !== `${options.folder}/${resourceFileName(manifest.kind, manifest.path)}`)
        manifest.source = { file: file.path, generated: false };
    },
  });
  // A folder's file where the console writes it is the console's: beside its pages for a folder of
  // pages only, else in the resource folder. One in the resource folder for a folder of pages only
  // is where the console wrote it before (#846): it is the console's too, and moves beside its
  // pages at the next push. Anywhere else, it is the repository's, and stays where it is.
  const pagesOnly = pagesOnlyFolders(parsed.manifests);
  for (const [manifest, asRead] of folderFilesRead) {
    const places = [
      `${options.folder}/${manifest.path}.yaml`,
      `${options.folder}/${resourceFileName(manifest.kind, manifest.path, pagesOnly)}`,
    ];
    if (!places.includes(asRead)) {
      manifest.source = {
        file: found.get(manifest.key ?? manifest.path) ?? asRead,
        generated: false,
      };
    }
  }
  // A source with no resource beside it is only somebody's TypeScript, unless it is where the console writes.
  return {
    manifests: parsed.manifests,
    problems: parsed.problems.filter(
      (problem) => !saysNothingBeside(problem) || problem.startsWith(`${options.folder}/`),
    ),
    files: found,
    warnings,
  };
}
