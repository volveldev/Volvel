import { type BundleManifest, keyOf } from "./bundle.js";
import { ROW_OF } from "./flow-words.js";

/**
 * The fields of a body that name another resource, by what they are called.
 * A script's `uses` lists are named apart, since each is a list under `uses`.
 */
const NAMING = new Set([
  "script",
  "flow",
  "flows",
  "event",
  "source",
  "connector",
  "interface",
  "table",
  "references",
  "resource",
  "notify",
  "reads",
]);
const USES = new Set([
  "connections",
  "connectionGroups",
  "variables",
  "events",
  "tables",
  "sources",
]);
/** What a flow's step hands its script, each a list under `with` (`GRANT_KINDS`). */
const WITH = new Set(["connections", "tables", "events"]);

/**
 * Whether the field `name`, at `where` in a body, names another resource by its path (#828). Each
 * field a kind's schema types as a path is here, but a table's or a model's `renamedFrom`, which
 * is its own old path:
 * - by its name (`NAMING`): a step's `script`, a schedule's `flow`, a trigger's `event`, a
 *   binding's `resource`, a widget's `table` or `query`, a model's `reads`, an app's `interface`;
 * - in a list under `uses` (a script, a model, a source) or under a flow step's `with`;
 * - a step's `allow`, the flows a step may start, as a list (a table rule's `allow` is a word);
 * - `x-row-of`, the table a field of a form or a start is a row of;
 * - `path` in an action's `target` (`{ kind, path }`), and in a widget's step that starts a flow
 *   or a script (`{ do: "flow", path }`).
 * `extra` names the fields that only one caller reads as naming a resource.
 */
function namesAt(name: string, where: string, value: unknown, extra?: (name: string) => boolean) {
  if (where.endsWith("/uses")) return USES.has(name);
  if (where.endsWith("/with")) return WITH.has(name);
  if (name === "path") return where.endsWith("/target") || /\/steps\/\d+$/.test(where);
  if (name === "allow") return Array.isArray(value);
  return NAMING.has(name) || name === ROW_OF || extra?.(name) === true;
}

/**
 * Whether a body names the resource at `path`: by the fields `resolveKeyReferences` follows, and
 * also a widget input that reads a saved query (`query`), a theme (`theme`) and, when `path` is a
 * widget's, a widget's `type`. What names a resource before it is deleted (#381).
 */
export function namesPath(
  body: unknown,
  path: string,
  options: { widget?: boolean | undefined } = {},
): boolean {
  const extra = (name: string) =>
    name === "query" || name === "theme" || (options.widget === true && name === "type");
  const walk = (value: unknown, where: string, names: boolean): boolean => {
    if (typeof value === "string") return names && value === path;
    if (Array.isArray(value)) {
      return value.some((item, index) => walk(item, `${where}/${index}`, names));
    }
    if (value === null || typeof value !== "object") return false;
    return Object.entries(value as Record<string, unknown>).some(([name, field]) =>
      walk(field, `${where}/${name}`, namesAt(name, where, field, extra)),
    );
  };
  return walk(body, "/body", false);
}

/**
 * Lets a reference written as text name a resource by its key as well as by
 * its path. After a resource moves, what refers to it by the path it had, which
 * is its key, keeps building: the reference is rewritten to the path it has now.
 *
 * A path always wins. Only a text that is no resource's path, and is the key of
 * one whose path is another, is rewritten. References made by handing over the
 * definition itself never need this: they carry the path already.
 *
 * Returns the manifests to build with, and a line for each reference it rewrote,
 * so that whoever builds can move it to the path at leisure.
 */
export function resolveKeyReferences(manifests: readonly BundleManifest[]): {
  manifests: BundleManifest[];
  rewritten: string[];
} {
  const paths = new Set(manifests.map((manifest) => manifest.path));
  const moved = new Map<string, string>();
  for (const manifest of manifests) {
    const key = keyOf(manifest);
    if (key !== manifest.path && !paths.has(key)) moved.set(key, manifest.path);
  }
  if (moved.size === 0) return { manifests: [...manifests], rewritten: [] };

  const rewritten: string[] = [];
  const swap = (owner: BundleManifest, where: string, value: unknown): unknown => {
    if (typeof value !== "string") return value;
    const now = moved.get(value);
    if (now === undefined) return value;
    rewritten.push(
      `${owner.path} (${owner.kind}): ${where} names "${value}" by its key. It is at "${now}" now.`,
    );
    return now;
  };
  /** `naming` says the value at `where` is a reference, or a list of them. */
  const walk = (owner: BundleManifest, where: string, value: unknown, naming: boolean): unknown => {
    if (typeof value === "string") return naming ? swap(owner, where, value) : value;
    if (Array.isArray(value)) {
      return value.map((item, index) =>
        walk(owner, `${where}/${index}`, item, naming && typeof item === "string"),
      );
    }
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([name, field]) => [
        name,
        walk(owner, `${where}/${name}`, field, namesAt(name, where, field)),
      ]),
    );
  };
  return {
    manifests: manifests.map((manifest) => ({
      ...manifest,
      body: walk(manifest, "/body", manifest.body, false) as Record<string, unknown>,
    })),
    rewritten,
  };
}

/** One reference `rewriteReferences` changed: where in the body, what it said, what it says now. */
export interface RewrittenReference {
  /** A JSON pointer into the body: `/nodes/quote/script`. */
  where: string;
  from: string;
  to: string;
}

/**
 * A body with each reference to a moved path written as the path it moves to: the fields
 * `namesPath` reads as naming a resource (`namesAt`: a flow step's `script` and `with`, a
 * binding's `resource`, a trigger's target, a widget's `table` or `query`, a script's `uses`),
 * and a widget's `type`. Only a whole value that is one of the moved paths is changed: text that
 * only contains one, such as a description, is left as it is. What a folder move drafts
 * (decision 0031, section 8).
 *
 * `folder` is the folder that moves, for what names a folder and not a resource: an app's `docs`,
 * the folder of pages it serves, at the folder or under it.
 */
export function rewriteReferences(
  body: Record<string, unknown>,
  moved: ReadonlyMap<string, string>,
  folder?: { from: string; to: string },
): { body: Record<string, unknown>; rewritten: RewrittenReference[] } {
  const rewritten: RewrittenReference[] = [];
  const extra = (name: string) => name === "query" || name === "theme" || name === "type";
  const movedFolder = (value: string) =>
    folder === undefined
      ? undefined
      : value === folder.from
        ? folder.to
        : value.startsWith(`${folder.from}/`)
          ? `${folder.to}${value.slice(folder.from.length)}`
          : undefined;
  const walk = (value: unknown, where: string, names: boolean | "folder"): unknown => {
    if (typeof value === "string") {
      const now = names === "folder" ? movedFolder(value) : names ? moved.get(value) : undefined;
      if (now === undefined) return value;
      rewritten.push({ where, from: value, to: now });
      return now;
    }
    if (Array.isArray(value)) {
      return value.map((item, index) => walk(item, `${where}/${index}`, names));
    }
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([name, field]) => [
        name,
        walk(
          field,
          `${where}/${name.replaceAll("~", "~0").replaceAll("/", "~1")}`,
          // An app's `docs` names a folder of pages, at the top of its body.
          where === "" && name === "docs" ? "folder" : namesAt(name, where, field, extra),
        ),
      ]),
    );
  };
  const next = walk(body, "", false) as Record<string, unknown>;
  return { body: rewritten.length > 0 ? next : body, rewritten };
}
