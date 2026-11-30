import { parse } from "@marcbachmann/cel-js";

/**
 * How an expression looks at rest in a form: a plain path is a chip (`trigger · quantity`), a
 * literal is text, and anything else is its source in monospace. Found by parsing, never by
 * matching text.
 */
export type Chip =
  | {
      kind: "path";
      /** The names along the path, as they read: `steps.x.output.y` is x, y. */
      parts: string[];
      /** The first name, which says what the path starts from: `trigger`, a step, `item`. */
      root: string;
      /** The expression as written. */
      source: string;
    }
  | { kind: "text"; text: string; source: string }
  /** The name of a field of an object written out, before the chips of its value. */
  | { kind: "key"; name: string; source: string }
  | { kind: "code"; source: string }
  /** A map or list laid out over lines shows its first entry, then how many more it has: `+ 4 more`. */
  | { kind: "more"; count: number; source: string };

interface Node {
  op: string;
  args: unknown;
  start?: number;
  end?: number;
}
const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && "op" in value && "args" in value;

/** The names of a path of selections, or undefined when the node is anything else. */
function pathOf(node: unknown): string[] | undefined {
  if (!isNode(node)) return undefined;
  if (node.op === "id") return [node.args as string];
  if (node.op === "." || node.op === ".?") {
    const [target, field] = node.args as [unknown, string];
    const before = pathOf(target);
    return before ? [...before, field] : undefined;
  }
  if (node.op === "[]" || node.op === "[?]") {
    const [target, key] = node.args as [unknown, unknown];
    const before = pathOf(target);
    if (!before || !isNode(key) || key.op !== "value") return undefined;
    const value = key.args;
    return typeof value === "string" || typeof value === "number"
      ? [...before, String(value)]
      : undefined;
  }
  return undefined;
}

const more = (count: number): Chip => ({ kind: "more", count, source: `+ ${count} more` });

/** What to draw for an expression: one chip for a path, one piece of text for a literal. */
export function chipsOf(expression: string): Chip[] {
  const source = expression.trim();
  if (source === "") return [];
  let ast: unknown;
  try {
    ast = parse(source).ast;
  } catch {
    return [{ kind: "code", source }];
  }
  // An object written out reads as its names, each followed by the chips of its value.
  if (isNode(ast) && ast.op === "map" && Array.isArray(ast.args) && ast.args.length > 0) {
    const entries = ast.args as [Node, Node][];
    if (
      entries.every(
        ([key, value]) =>
          isNode(key) &&
          key.op === "value" &&
          typeof key.args === "string" &&
          typeof value?.start === "number" &&
          typeof value.end === "number",
      )
    ) {
      const shown = entries.length > 1 && source.includes("\n") ? entries.slice(0, 1) : entries;
      const chips: Chip[] = shown.flatMap(([key, value]) => [
        { kind: "key" as const, name: key.args as string, source: `${key.args}:` },
        ...chipsOf(source.slice(value.start, value.end)),
      ]);
      return shown === entries ? chips : [...chips, more(entries.length - 1)];
    }
  }
  // A list laid out over lines: its first item, and how many more.
  if (isNode(ast) && ast.op === "list" && Array.isArray(ast.args) && ast.args.length > 1) {
    const [first] = ast.args as Node[];
    if (
      source.includes("\n") &&
      typeof first?.start === "number" &&
      typeof first.end === "number"
    ) {
      return [...chipsOf(source.slice(first.start, first.end)), more(ast.args.length - 1)];
    }
  }
  const path = pathOf(ast);
  if (path) {
    const [root, ...rest] = path as [string, ...string[]];
    // `steps.x.output.y` reads as x, y: the same value as the short path `x.y`.
    const parts =
      root === "steps" ? rest.filter((one, at) => !(at === 1 && one === "output")) : rest;
    if (root === "steps" && parts.length > 0) {
      return [{ kind: "path", root: parts[0] as string, parts: parts.slice(1), source }];
    }
    return [{ kind: "path", root, parts: rest, source }];
  }
  if (isNode(ast) && ast.op === "value") {
    const value = ast.args;
    if (typeof value === "string") return [{ kind: "text", text: value, source }];
    if (typeof value === "number" || typeof value === "boolean") {
      return [{ kind: "text", text: String(value), source }];
    }
  }
  return [{ kind: "code", source }];
}
