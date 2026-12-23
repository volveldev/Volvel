import type { FlowBody, FlowEdge, FlowNode } from "@volvel/manifest";
import { fc, PROPERTY_TIMEOUT, runs } from "@volvel/manifest/testing";
import { expect, test } from "vitest";
import { type RanStep, retryPlan } from "./kernel/flows/retry.js";

/** The rules of what a retry keeps, for generated flows, runs of them, and changes to them. */

const NAMES = ["a", "b", "c", "d", "e", "f"];
const start = { type: "trigger", trigger: { type: "manual" } } as FlowNode;
const step = (value: number) => ({ type: "set", values: { ok: String(value) } }) as FlowNode;

/** Each step comes after steps that are before it, so there is no circle. Some edges are error paths. */
const flow: fc.Arbitrary<FlowBody> = fc
  .array(fc.array(fc.tuple(fc.nat(9), fc.nat(3)), { minLength: 1, maxLength: 3 }), {
    minLength: 1,
    maxLength: NAMES.length,
  })
  .map((all) => {
    const names = ["start", ...NAMES.slice(0, all.length)];
    const edges = all.flatMap((into, at) => {
      const from = new Map(into.map(([one, way]) => [names[one % (at + 1)] as string, way]));
      return [...from].map(([one, way]): FlowEdge => {
        const edge = { from: one, to: names[at + 1] as string };
        return way === 0 && one !== "start" ? { ...edge, error: true } : edge;
      });
    });
    return {
      nodes: Object.fromEntries(names.map((name) => [name, name === "start" ? start : step(0)])),
      edges,
    };
  });

type Change = {
  what: "rename" | "remove" | "insert before" | "redefine" | "no error path";
  which: number;
};
const change: fc.Arbitrary<Change> = fc.record({
  what: fc.constantFrom("rename", "remove", "insert before", "redefine", "no error path"),
  which: fc.nat(20),
});

function changed(body: FlowBody, { what, which }: Change, at: number): FlowBody {
  const names = Object.keys(body.nodes).filter((name) => name !== "start");
  const node = names[which % Math.max(1, names.length)];
  if (!node) return body;
  const fresh = `new_${at}`;
  const nodes = { ...body.nodes };
  if (what === "redefine") return { ...body, nodes: { ...nodes, [node]: step(at + 1) } };
  if (what === "no error path") {
    return { nodes, edges: body.edges.filter((edge) => edge.from !== node || !edge.error) };
  }
  if (what === "insert before") {
    const edges = body.edges.map((edge) => (edge.to === node ? { ...edge, to: fresh } : edge));
    return {
      nodes: { ...nodes, [fresh]: step(0) },
      edges: [...edges, { from: fresh, to: node }],
    };
  }
  delete nodes[node];
  if (what === "remove") {
    return { nodes, edges: body.edges.filter((edge) => edge.from !== node && edge.to !== node) };
  }
  const now = (name: string) => (name === node ? fresh : name);
  return {
    nodes: { ...nodes, [fresh]: step(0) },
    edges: body.edges.map((edge) => ({ ...edge, from: now(edge.from), to: now(edge.to) })),
  };
}

/** How each step ended, or null for one that the run never came to. */
const ends = fc.array(fc.constantFrom("succeeded", "skipped", "failed", "cancelled", null), {
  minLength: NAMES.length,
  maxLength: NAMES.length,
});

test(
  "what a retry keeps was done with all before it, and stands where it stood",
  () => {
    fc.assert(
      fc.property(flow, ends, fc.array(change, { maxLength: 3 }), (ranOn, how, changes) => {
        const runsOn = changes.reduce(changed, ranOn);
        const caught = (body: FlowBody, node: string) =>
          body.edges.some((edge) => edge.from === node && edge.error);
        const row = (node_id: string, status: string): RanStep => ({
          node_id,
          status,
          item_key: "",
          handled: status === "failed" && caught(ranOn, node_id),
          output_name: null,
        });
        const steps = [
          row("start", "succeeded"),
          ...NAMES.flatMap((name, at) => {
            const status = how[at];
            return ranOn.nodes[name] && status ? [row(name, status)] : [];
          }),
        ];
        const ended = new Map(steps.map((one) => [one.node_id, one.status]));
        const plan = retryPlan({ ranOn, runsOn, steps, triggerNode: "start" });
        const kept = new Set(["start", ...plan.kept]);

        // The version it runs on has one say in what was done: whether it still handles a failure.
        const same = retryPlan({ ranOn, runsOn: ranOn, steps, triggerNode: "start" });
        expect(same.changed).toEqual([]);
        expect(same.kept).toEqual(expect.arrayContaining(plan.kept));
        if (same.kept.every((node) => ended.get(node) !== "failed" || caught(runsOn, node))) {
          expect(plan.kept).toEqual(same.kept);
        }

        for (const node of plan.kept) {
          expect(["succeeded", "skipped", "failed"]).toContain(ended.get(node));
          if (ended.get(node) === "failed") expect(caught(runsOn, node), node).toBe(true);
        }
        if (plan.changed.length > 0) return;

        // Each step of the new version is kept or runs. None is left out, and none is both.
        const work = Object.keys(runsOn.nodes).filter((node) => node !== "start");
        expect([...plan.kept, ...plan.again].sort()).toEqual(work.sort());
        // Nothing is kept behind a step that runs again or is new.
        for (const { from, to } of runsOn.edges) {
          if (!kept.has(to) || kept.has(from)) continue;
          expect(ranOn.nodes[from], `${to} is kept behind ${from}, which is new`).toBeDefined();
          expect(ended.has(from), `${to} is kept behind ${from}, which runs again`).toBe(false);
        }
      }),
      runs(300),
    );
  },
  PROPERTY_TIMEOUT,
);

test("on the version that ran, the start is the step it was, whatever that version says of it", () => {
  const nodes = {
    first: { ...start, key: "second" } as FlowNode,
    second: start,
    a: step(0),
  };
  const body: FlowBody = { nodes, edges: [{ from: "second", to: "a" }] };
  // Two starts by one key, and a start that is no trigger or not there: neither can be deployed.
  for (const triggerNode of ["first", "second", "a", "gone"]) {
    const plan = retryPlan({ ranOn: body, runsOn: structuredClone(body), steps: [], triggerNode });
    expect(plan.start).toBe(triggerNode);
  }
});
