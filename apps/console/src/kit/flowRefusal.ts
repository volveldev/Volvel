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
}

const OFFSET = /\s*\(at \d+-\d+\)$/;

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
    };
  }
  const flow = /^(.+) \(flow\)$/.exec(entry.path)?.[1];
  if (!flow) return undefined;
  const at = /^\/body\/nodes\/([^/\s]+)(?:\/(\S+))?\s+(.*)$/s.exec(entry.message);
  // Where in the text an expression went wrong means nothing to a person who sees the field.
  const clean = (text: string) => text.replace(OFFSET, "");
  const node = at?.[1];
  const where = at?.[2];
  return {
    flow,
    ...(node ? { node } : {}),
    ...(where ? { where } : {}),
    sentence: clean(at ? (at[3] as string) : entry.message),
    words: clean(inWords(entry.message)),
    typed: OFFSET.test(entry.message),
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

/** What a refusal of flows counts: "3 type errors", or "2 errors" when some are not about an expression. */
export const refusedCount = (flows: readonly FlowRefusal[]) =>
  `${flows.length} ${flows.every((one) => one.typed) ? "type error" : "error"}${flows.length === 1 ? "" : "s"}`;
