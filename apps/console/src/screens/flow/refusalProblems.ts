import type { FlowRefusal } from "../../kit/flowRefusal.ts";
import type { Problem } from "../FlowEditor.tsx";

/** The step's own settings, to find the position of a value among its rows. */
type Settings = Record<string, unknown>;

/**
 * The inspector field a refusal's place is drawn as, to put the cursor in it: the checker names
 * `values/total` and the field is the row's expression, `value-0`.
 */
export function fieldOfRefusal(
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

/** The place in a step as a person names it: the row, the case, the input, not the manifest's address. */
function placeInWords(
  nodes: Record<string, Settings | undefined>,
  node: string,
  where: string | undefined,
): string | undefined {
  if (!where) return undefined;
  const [key = "", name, rest] = where.split("/");
  if ((key === "values" || key === "headers") && name)
    return `${key === "headers" ? "header" : "value"} "${name}"`;
  if (key === "inputs" && name) return `input "${name}"`;
  if (key === "cases" && name !== undefined && rest === "when") {
    const named = (nodes[node]?.cases as { name?: string }[] | undefined)?.[Number(name)]?.name;
    return named ? `case "${named}", when` : `case ${Number(name) + 1}, when`;
  }
  return undefined;
}

/**
 * What a refusal names, as the editor's problems: those of this flow each with its step and field,
 * those of another flow with its name, to link to it.
 */
export function refusalProblems(
  flows: readonly FlowRefusal[],
  path: string | undefined,
  nodes: Record<string, Settings | undefined>,
): Problem[] {
  return flows.map((one) => {
    if (one.flow !== path) return { message: one.words, flow: one.flow };
    const field = one.node ? fieldOfRefusal(nodes, one.node, one.where) : undefined;
    const place = one.node ? placeInWords(nodes, one.node, one.where) : undefined;
    return {
      message: place ? `${one.node}, ${place}: ${one.sentence}` : one.words,
      ...(one.node ? { node: one.node } : {}),
      ...(field ? { field } : {}),
    };
  });
}

/**
 * The editor's own problems, then those a refusal named that are not among them. One the editor
 * already lists (the same step, the same sentence) is said once; a refusal's own repeats are too.
 */
export function mergeProblems(found: readonly Problem[], refused: readonly Problem[]): Problem[] {
  const out = [...found];
  for (const one of refused) {
    const listed = out.some(
      (have) =>
        have.node === one.node &&
        have.flow === one.flow &&
        (have.message === one.message ||
          (sentenceOf(one.message) !== "" && have.message.includes(sentenceOf(one.message)))),
    );
    if (!listed) out.push(one);
  }
  return out;
}

/** What follows the place in `step, place: sentence`. */
const sentenceOf = (message: string): string => message.replace(/^[^:]*:\s*/, "");
