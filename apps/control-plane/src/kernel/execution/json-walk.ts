import { badRequest } from "../errors.js";

/**
 * Walks JSON a tenant wrote (a binding's settings, a payload) with a stack of its own, never by
 * calling itself, so a value nested deep is no harm. `visit` is called for each value with the
 * key it is under. Past `depth` levels or `nodes` values the rest is not walked, and `whole`
 * says so.
 */
export function walkJson(
  value: unknown,
  visit: (inner: unknown, key: string | undefined) => void,
  limits: { depth: number; nodes: number },
): { whole: boolean } {
  const stack: [unknown, string | undefined, number][] = [[value, undefined, 0]];
  let nodes = 0;
  let whole = true;
  while (stack.length > 0) {
    const [inner, key, depth] = stack.pop() as [unknown, string | undefined, number];
    if (++nodes > limits.nodes) return { whole: false };
    visit(inner, key);
    if (typeof inner !== "object" || inner === null) continue;
    if (depth >= limits.depth) {
      whole = false;
      continue;
    }
    if (Array.isArray(inner)) {
      for (const item of inner) stack.push([item, undefined, depth + 1]);
    } else {
      for (const [name, item] of Object.entries(inner)) stack.push([item, name, depth + 1]);
    }
  }
  return { whole };
}

/** The deepest, and the most values, a binding's settings may hold. */
const CONFIG_DEPTH = 32;
const CONFIG_NODES = 10_000;

/**
 * Refuses settings for a connection, a connection group's member or a data source that are
 * nested deeper than `CONFIG_DEPTH` levels or hold more than `CONFIG_NODES` values: no settings
 * need that many.
 */
export function checkConfigShape(config: unknown) {
  const { whole } = walkJson(config, () => {}, { depth: CONFIG_DEPTH, nodes: CONFIG_NODES });
  if (!whole) {
    throw badRequest(
      `The settings are nested deeper than ${CONFIG_DEPTH} levels or hold more than ${CONFIG_NODES.toLocaleString("en-US")} values. Give them in a flatter shape.`,
    );
  }
}
