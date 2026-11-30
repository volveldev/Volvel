import { PARSE_SENTENCE } from "@volvel/manifest";
import { inWords } from "./refusalWords.ts";

/** What a refusal names: a place and a sentence. */
export interface RefusalItem {
  path: string;
  message: string;
  /** A flow's type error says these as fields; an older server does not, and the text is read. */
  flow?: string;
  node?: string;
  field?: string;
  range?: { start: number; end: number };
  sentence?: string;
}

/** One entry of a refusal that is about a flow, read into its parts. */
export interface FlowRefusal {
  /** The flow, by path. */
  flow: string;
  /** The step, when the entry names one. */
  node?: string;
  /** The place in the step, as the checker names it: `values/total`, `cases/0/when`, `input`. */
  where?: string;
  /** The checker's sentence, without where in the text it was found. */
  sentence: string;
  /** The sentence with its step and field, in words. */
  words: string;
  /** An expression the checker found wrong (it says where in the text), not another fault of the flow. */
  typed: boolean;
  /** What kind of mistake it is, for the count a refusal is told by. */
  kind: RefusalKind;
}

/**
 * - `type`: the checker read the expression and it gives or reads something it may not;
 * - `parse`: the expression is not complete, or too long or deep to read;
 * - `expression`: the instance's evaluator refused it, and its text is needed to say which of
 *   the two (`settleKinds` in the editor reads it);
 * - `other`: a fault of the flow that is not an expression's.
 */
export type RefusalKind = "type" | "parse" | "expression" | "other";

const OFFSET = /\s*\(at \d+-\d+\)$/;
/**
 * The checker's sentences for an expression it could not read, as `flow-check` words them: the
 * parser's mistakes in plain words (#220), and an older server's "this is not a complete expression".
 */
const UNREAD = {
  test: (sentence: string) =>
    PARSE_SENTENCE.test(sentence) ||
    /^(this is not a complete expression|an expression is at most)|Split it into shorter expressions/.test(
      sentence,
    ),
};
/** The evaluator's sentence, after the field it is about. */
const EVALUATOR = /^is not a valid expression\b/;

const kindOf = (sentence: string, typed: boolean): RefusalKind =>
  typed
    ? UNREAD.test(sentence)
      ? "parse"
      : "type"
    : EVALUATOR.test(sentence)
      ? "expression"
      : "other";

/**
 * A refusal's entry about a flow reads `{ path: "orders/handle (flow)", message: "/body/nodes/a/values/x
 * … (at 3-9)" }`. Anything else (a script that does not build, a connection not set up) is not one.
 */
export function flowRefusal(entry: RefusalItem): FlowRefusal | undefined {
  // The fields first: nothing is taken from the text when the server gave them.
  if (entry.flow !== undefined && entry.sentence !== undefined) {
    const place = entry.field ? `/${entry.field}` : "";
    return {
      flow: entry.flow,
      ...(entry.node ? { node: entry.node } : {}),
      ...(entry.field ? { where: entry.field } : {}),
      sentence: entry.sentence,
      words: entry.node
        ? inWords(`/body/nodes/${entry.node}${place} ${entry.sentence}`)
        : entry.sentence,
      typed: entry.range !== undefined,
      kind: kindOf(entry.sentence, entry.range !== undefined),
    };
  }
  const flow = /^(.+) \(flow\)$/.exec(entry.path)?.[1];
  if (!flow) return undefined;
  const at = /^\/body\/nodes\/([^/\s]+)(?:\/(\S+))?\s+(.*)$/s.exec(entry.message);
  // Where in the text an expression went wrong means nothing to a person who sees the field.
  const clean = (text: string) => text.replace(OFFSET, "");
  const node = at?.[1];
  const where = at?.[2];
  const sentence = clean(at ? (at[3] as string) : entry.message);
  const typed = OFFSET.test(entry.message);
  return {
    flow,
    ...(node ? { node } : {}),
    ...(where ? { where } : {}),
    sentence,
    words: clean(inWords(entry.message)),
    typed,
    kind: kindOf(sentence, typed),
  };
}

/** The entries that are about a flow, and what is left. */
export function splitRefusal(errors: readonly RefusalItem[]): {
  flows: FlowRefusal[];
  rest: RefusalItem[];
} {
  const flows: FlowRefusal[] = [];
  const rest: RefusalItem[] = [];
  for (const one of errors) {
    const read = flowRefusal(one);
    if (read) flows.push(read);
    else rest.push(one);
  }
  return { flows, rest };
}

/** The mistakes of a refusal, each once: two entries about the same field of a step are one. */
export function eachOnce(flows: readonly FlowRefusal[]): FlowRefusal[] {
  // The more a kind says, the more it is believed of the same field.
  const rank: Record<RefusalKind, number> = { type: 3, parse: 3, expression: 2, other: 1 };
  const byPlace = new Map<string, FlowRefusal>();
  for (const one of flows) {
    const place =
      one.node && one.where
        ? `${one.flow}\n${one.node}\n${one.where}`
        : `${one.flow}\n${one.words}`;
    const was = byPlace.get(place);
    if (!was || rank[one.kind] > rank[was.kind]) byPlace.set(place, one);
  }
  return [...byPlace.values()];
}

const KIND_WORDS: Record<RefusalKind, [one: string, many: string]> = {
  type: ["type error", "type errors"],
  parse: ["expression that does not parse", "expressions that do not parse"],
  expression: ["expression that is not valid", "expressions that are not valid"],
  other: ["other error", "other errors"],
};

/**
 * What a refusal of flows counts, each mistake once and by its kind: "1 type error", "2
 * expressions that do not parse", "1 type error and 1 other error"; "2 errors" when none is an
 * expression's.
 */
export function refusedCount(flows: readonly FlowRefusal[]): string {
  const once = eachOnce(flows);
  const counts = new Map<RefusalKind, number>();
  for (const one of once) counts.set(one.kind, (counts.get(one.kind) ?? 0) + 1);
  const kinds = (["type", "parse", "expression", "other"] as const).filter((kind) =>
    counts.has(kind),
  );
  if (kinds.length === 1 && kinds[0] === "other") {
    return `${once.length} error${once.length === 1 ? "" : "s"}`;
  }
  const parts = kinds.map((kind) => {
    const n = counts.get(kind) as number;
    return `${n} ${KIND_WORDS[kind][n === 1 ? 0 : 1]}`;
  });
  return parts.length > 1
    ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`
    : (parts[0] ?? "0 errors");
}
