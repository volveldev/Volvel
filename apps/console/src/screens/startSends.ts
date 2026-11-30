import {
  type FlowBody,
  type FlowNode,
  flowExpressions,
  flowUpstream,
  type SchemaContext,
  type ScopeField,
  type ScopeType,
  schemaToScopeType,
  startsReaching,
  stepOutputSchema,
  unionOfStarts,
} from "@volvel/manifest";

/**
 * "What each start sends": which fields every start of a flow gives, and which steps read them.
 * The rule is the typed scope's (decision 0009, 1): a field of `trigger` is certain to a step only
 * when every start that can reach it sends it. The table explains; it never offers a fix, since
 * adding the field to the start is done in the builder.
 */

/** What a start does with a field: gives it, gives it when there is one, does not, or declares nothing. */
export type Sends = "sent" | "when present" | "missing" | "not declared";

export interface StartsTable {
  starts: { id: string; type: string }[];
  rows: {
    field: string;
    cells: Sends[];
    /** The starts that do not send it. */
    missing: string[];
    /** The steps that read `trigger.<field>`, with, for a missing field, only those a start without it can reach. */
    readers: string[];
  }[];
}

/** What a type is called to a person. */
export function typeWord(type: ScopeType): string {
  switch (type.kind) {
    case "string":
      return "text";
    case "double":
      return "number";
    case "bool":
      return "yes or no";
    case "timestamp":
      return "time";
    case "list":
      return `list of ${typeWord(type.item)}`;
    case "object":
      return "object";
    default:
      return "anything";
  }
}

/** The fields `trigger.<name>` a step reads, by the step that reads them. */
export function triggerReads(body: Pick<FlowBody, "nodes" | "edges">): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const { path, expression } of flowExpressions(body as FlowBody)) {
    const step = /^\/body\/nodes\/([^/]+)\//.exec(path)?.[1];
    if (!step || body.nodes[step]?.type === "trigger") continue;
    for (const match of expression.matchAll(/(?<![\w.])trigger\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
      const field = match[1] as string;
      if (!found.has(field)) found.set(field, new Set());
      found.get(field)?.add(step);
    }
  }
  return found;
}

/** The table, or nothing when the flow has fewer than two starts. */
export function startsTable(
  body: Pick<FlowBody, "nodes" | "edges">,
  context: SchemaContext = {},
): StartsTable | undefined {
  const ids = Object.keys(body.nodes).filter((id) => body.nodes[id]?.type === "trigger");
  if (ids.length < 2) return undefined;
  const typed = ids.map((id) => ({
    name: id,
    type: schemaToScopeType(stepOutputSchema(body.nodes[id] as FlowNode, context)),
  }));
  const union = unionOfStarts(typed);
  const fields: Record<string, ScopeField> = union.kind === "object" ? union.fields : {};
  const reads = triggerReads(body);
  const names = [...new Set([...Object.keys(fields), ...reads.keys()])];
  const upstream = flowUpstream(body);
  const rows = names.map((field) => {
    const cells = typed.map((start): Sends => {
      if (start.type.kind !== "object") return "not declared";
      const own = start.type.fields[field];
      if (own) return own.optional ? "when present" : "sent";
      return start.type.open === false ? "missing" : "not declared";
    });
    const missing = ids.filter((_, at) => cells[at] === "missing");
    const reading = [...(reads.get(field) ?? [])];
    const readers =
      missing.length === 0
        ? reading
        : reading.filter((step) =>
            startsReaching(body, step, upstream).some((start) => missing.includes(start)),
          );
    return { field, cells, missing, readers };
  });
  return {
    starts: ids.map((id) => ({
      id,
      type: (body.nodes[id] as { trigger: { type: string } }).trigger.type,
    })),
    rows,
  };
}
