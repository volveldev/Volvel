import { parse } from "@marcbachmann/cel-js";
import type { FlowRefusal } from "../../kit/flowRefusal.ts";
import { fieldOfPlace } from "../../kit/problemField.ts";
import type { Problem } from "../FlowEditor.tsx";

type Settings = Record<string, unknown>;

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
    // The inspector's field, or the place itself, as the editor's own check names it.
    const field = one.node ? (fieldOfPlace(nodes, one.node, one.where) ?? one.where) : undefined;
    const place = one.node ? placeInWords(nodes, one.node, one.where) : undefined;
    return {
      message: place ? `${one.node}, ${place}: ${one.sentence}` : one.words,
      ...(one.node ? { node: one.node } : {}),
      ...(field ? { field } : {}),
    };
  });
}

/** The text of the field a place in a step names (`values/total`, `cases/0/when`), when it is text. */
function textAt(settings: Settings | undefined, where: string): string | undefined {
  let at: unknown = settings;
  for (const key of where.split("/")) {
    if (typeof at !== "object" || at === null) return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  return typeof at === "string" ? at : undefined;
}

/**
 * Says of each expression the instance's evaluator refused in this flow whether it does not parse
 * or does not type, by parsing its text as the editor has it. One in another flow, or one whose
 * text is not at hand, stays as it is.
 */
export function settleKinds(
  flows: readonly FlowRefusal[],
  path: string | undefined,
  nodes: Record<string, Settings | undefined>,
): FlowRefusal[] {
  return flows.map((one) => {
    if (one.kind !== "expression" || one.flow !== path || !one.node || !one.where) return one;
    const text = textAt(nodes[one.node], one.where);
    if (text === undefined) return one;
    try {
      parse(text);
      return { ...one, kind: "type" };
    } catch {
      return { ...one, kind: "parse" };
    }
  });
}

/**
 * The editor's own problems, then those a refusal named that are not among them. One the editor
 * already lists (the same step and field, or the same step and sentence) is said once; a
 * refusal's own repeats are too. One mistake is one line, however many checks found it.
 */
export function mergeProblems(found: readonly Problem[], refused: readonly Problem[]): Problem[] {
  const out = [...found];
  for (const one of refused) {
    const listed = out.some(
      (have) =>
        have.node === one.node &&
        have.flow === one.flow &&
        ((one.field !== undefined && have.field === one.field) ||
          have.message === one.message ||
          (sentenceOf(one.message) !== "" && have.message.includes(sentenceOf(one.message)))),
    );
    if (!listed) out.push(one);
  }
  return out;
}

/** What follows the place in `step, place: sentence`. */
const sentenceOf = (message: string): string => message.replace(/^[^:]*:\s*/, "");
