import type { CanvasNode } from "../FlowCanvasParts.tsx";
import type { Problem } from "../FlowEditor.tsx";
import { setNameProblem } from "../FlowStepSet.tsx";

/**
 * The names the values of a step ask for and cannot have, by the name each is stored under. The
 * draft holds only the stored one, so the editor keeps these with the step: they are there when
 * the person comes back to it, an undo takes them back, and a deploy waits for them.
 */
export type RefusedNames = Record<string, string>;

/** Each refused name of a Set values step as a problem of the flow, with its step and its row. */
export function refusedNameProblems(nodes: readonly Pick<CanvasNode, "id" | "data">[]): Problem[] {
  return nodes.flatMap(({ id, data: { node, refused } }) => {
    if (node.type !== "set" || !refused) return [];
    const values = (node.values as Record<string, string> | undefined) ?? {};
    const stored = Object.keys(values);
    const rows = stored.map((name) => ({
      name: refused[name] ?? name,
      value: values[name] as string,
    }));
    return rows.flatMap((row, at) => {
      const why = row.name === stored[at] ? undefined : setNameProblem(rows, at, stored);
      return why
        ? [{ message: `${id}, value ${at + 1}: ${why}`, node: id, field: `name-${at}` }]
        : [];
    });
  });
}
