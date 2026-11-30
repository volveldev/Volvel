/** The step's own settings, to find the position of a value among its rows. */
type Settings = Record<string, unknown>;

/**
 * The inspector field a place in a step is drawn as, to put the cursor in it. The checker and the
 * typed scope name `values/total`; the field is the row's expression, `value-0`. One piece for
 * every problem list that goes to a field.
 */
export function fieldOfPlace(
  nodes: Record<string, Settings | undefined>,
  node: string,
  where: string | undefined,
): string | undefined {
  if (!where) return undefined;
  const [key = "", name, rest] = where.split("/");
  if (key === "values" || key === "headers") {
    const keys = Object.keys((nodes[node]?.[key] as Settings | undefined) ?? {});
    const at = name === undefined ? -1 : keys.indexOf(name);
    return at >= 0 ? `value-${at}` : undefined;
  }
  if (key === "inputs") return name === undefined ? "inputs" : `input-${name}`;
  if (key === "cases" && name !== undefined && rest === "when") return `when-${name}`;
  if (key === "body") return "respond-body";
  return key;
}
