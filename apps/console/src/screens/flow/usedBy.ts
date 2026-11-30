import { cel, isNode, renameInNode } from "../../flowRename.ts";

/**
 * Which steps read what a step gives, field by field: GIVES says "used by route, place" beside
 * each field (board 8, §5). Found by parsing, as a rename finds them (`flowRename`): the step is
 * renamed to a name no expression can hold, and the paths that start from that name are read.
 * So `quote.amount` and `steps.quote.output.amount` both count, and a string that only says
 * "quote" does not.
 */

const PROBE = "vx_probe_reads_this_step";

/** The paths of an expression that start at the probe: the names after it, or [] for the step itself. */
function readsOf(expression: string): string[][] {
  let ast: unknown;
  try {
    ast = cel.parse(expression).ast;
  } catch {
    return [];
  }
  const found: string[][] = [];
  /** The names along a path, outermost last, or undefined when it is not a plain path. */
  const pathOf = (node: unknown): string[] | undefined => {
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
      return typeof key.args === "string" ? [...before, key.args] : undefined;
    }
    return undefined;
  };
  const walk = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const one of value) walk(one);
      return;
    }
    if (!isNode(value)) return;
    const path = pathOf(value);
    if (path) {
      if (path[0] === PROBE) {
        found.push(path.slice(1));
        return;
      }
      if (path[0] === "steps" && path[1] === PROBE) {
        found.push(path[2] === "output" ? path.slice(3) : []);
        return;
      }
    }
    walk(value.args);
  };
  walk(ast);
  return found;
}

/** Every string in a value, however deep. */
function stringsOf(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const one of value) stringsOf(one, out);
  else if (value && typeof value === "object")
    for (const one of Object.values(value)) stringsOf(one, out);
  return out;
}

/**
 * For each field `step` gives, the steps that read it, in the order the steps are given. A step
 * that reads the output whole is listed under "".
 */
export function usedBy(
  step: string,
  nodes: Record<string, Record<string, unknown>>,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [id, node] of Object.entries(nodes)) {
    if (id === step) continue;
    const { node: probed, count } = renameInNode(node, step, PROBE);
    if (count === 0) continue;
    for (const text of stringsOf(probed)) {
      if (!text.includes(PROBE)) continue;
      for (const path of readsOf(text)) {
        const field = path[0] ?? "";
        const list = out.get(field) ?? [];
        if (!list.includes(id)) list.push(id);
        out.set(field, list);
      }
    }
  }
  return out;
}
