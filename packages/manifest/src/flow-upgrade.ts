import { isMap, isSeq, parseDocument, type YAMLMap } from "yaml";
import { type FlowEdge, upgradeFlowBody } from "./flow.js";

/**
 * A flow file (`*.flow.yaml`) brought to the shape of today: what `upgradeFlowBody` does to its
 * `body`, written back into the file with its comments and the order of its keys kept. Undefined
 * when the file needs nothing, or is not a flow file this can read.
 */
export function upgradeFlowFile(text: string): string | undefined {
  const document = parseDocument(text);
  if (document.errors.length > 0) return undefined;
  const body = document.toJS()?.body as { nodes?: unknown; edges?: unknown } | undefined;
  if (!body || typeof body !== "object") return undefined;
  const upgraded = upgradeFlowBody(body);
  if (upgraded === body) return undefined;
  // Each edge is changed where it stands, so that the comments around it stay.
  const seq = document.getIn(["body", "edges"], true);
  if (!isSeq(seq)) return undefined;
  const before = body.edges as FlowEdge[];
  const after = upgraded.edges as FlowEdge[];
  const items: unknown[] = [];
  let next = 0;
  for (const [index, edge] of before.entries()) {
    const item = seq.items[index];
    if (!isMap(item) || JSON.stringify(edge) === JSON.stringify(after[next])) {
      items.push(item);
      next += 1;
    } else if (edge.error) {
      // An error edge out of an approval: it stands for a refusal, and a copy for a timeout.
      const copy = (item as YAMLMap).clone() as YAMLMap;
      copy.commentBefore = null;
      copy.comment = null;
      for (const [one, outcome] of [
        [item, "refused"],
        [copy, "timed_out"],
      ] as const) {
        one.delete("error");
        one.set("output", outcome);
      }
      items.push(item, copy);
      next += 2;
    } else {
      item.set("output", "approved");
      items.push(item);
      next += 1;
    }
  }
  seq.items = items as typeof seq.items;
  return document.toString();
}

/**
 * The edges of a flow written in TypeScript with `defineFlow` that leave an approval without
 * naming an outcome. The code is not rewritten: each is listed, by where it stands, with what to
 * write. Read as text, so it finds the usual way of writing a flow, `ask: step.approval(…)` with
 * `["ask", "next"]` edges, and not every way.
 */
export function approvalEdgesInCode(
  text: string,
): { line: number; edge: string; from: string; to: string; write: string }[] {
  const found: { line: number; edge: string; from: string; to: string; write: string }[] = [];
  const approvals = [...text.matchAll(/\b(\w+)\s*:\s*step\.approval\s*\(/g)].map((one) => one[1]);
  for (const from of approvals) {
    const edge = new RegExp(
      `\\[\\s*["'\`]${from}["'\`]\\s*,\\s*["'\`]([^"'\`]+)["'\`]\\s*(?:,\\s*\\{([^}]*)\\})?\\s*\\]`,
      "g",
    );
    for (const match of text.matchAll(edge)) {
      const options = match[2] ?? "";
      if (/\bwhen\s*:/.test(options)) continue;
      const to = match[1] as string;
      const error = /\berror\s*:\s*true/.test(options);
      found.push({
        line: text.slice(0, match.index).split("\n").length,
        edge: match[0],
        from: from as string,
        to,
        write: error
          ? `["${from}", "${to}", { when: "refused" }] and ["${from}", "${to}", { when: "timed_out" }]`
          : `["${from}", "${to}", { when: "approved" }]`,
      });
    }
  }
  return found;
}
