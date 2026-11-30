import { describe, expect, test } from "vitest";
import type { BundleManifest } from "./bundle.js";
import { parseResourceFiles, renderResourceFiles } from "./files.js";
import { withFieldOrder } from "./index.js";
import { platformKinds, registerPlatformKinds } from "./kinds.js";
import { KindRegistry } from "./registry.js";

const registry = registerPlatformKinds(new KindRegistry());

const ORDER = ["line", "clinic", "sku", "item", "on_hand", "quantity"];
const input = {
  type: "object",
  properties: Object.fromEntries(ORDER.map((name) => [name, { type: "string" }])),
};

const orderFlow = (schema: object): BundleManifest => ({
  kind: "flow",
  schemaVersion: 1,
  path: "field-order/by-hand",
  ownership: "ui",
  body: {
    nodes: {
      by_hand: { type: "trigger", trigger: { type: "manual", input: schema } },
      done: { type: "script", script: "field-order/work" },
    },
    edges: [{ from: "by_hand", to: "done" }],
  },
});

describe("x-order in a stored schema", () => {
  test("is accepted when it names the schema's own properties", () => {
    const result = registry.validateManifest(orderFlow(withFieldOrder(input)));
    expect(result.ok ? [] : result.issues).toEqual([]);
  });

  test("a name that is not one of the properties is refused, with its path", () => {
    const result = registry.validateManifest(
      orderFlow({ ...input, "x-order": ["line", "colour"] }),
    );
    expect(result.ok ? [] : result.issues).toEqual([
      {
        path: "/body/nodes/by_hand/trigger/input/x-order",
        message: 'names "colour", which is not one of its properties',
      },
    ]);
  });

  test("an event's payload is held to it too", () => {
    const event = registry.validateManifest({
      kind: "event",
      schemaVersion: 1,
      path: "field-order/arrived",
      ownership: "code",
      body: { payload: { ...input, "x-order": "line" } },
    });
    expect(event.ok ? [] : event.issues).toEqual([
      { path: "/body/payload/x-order", message: "is not a list of property names" },
    ]);
  });

  test("a file writes the fields in their order and no x-order; reading it back gives it again", () => {
    // As jsonb gives it back: keys by length, then alphabetically.
    const stored = withFieldOrder(input);
    const shuffled = {
      ...stored,
      properties: Object.fromEntries(
        Object.entries(stored.properties).sort(
          ([a], [b]) => a.length - b.length || (a < b ? -1 : 1),
        ),
      ),
    };
    const [file] = renderResourceFiles([orderFlow(shuffled)], platformKinds);
    expect(file?.content).not.toContain("x-order");
    const lines = ORDER.map((name) => file?.content.indexOf(`        ${name}:`) ?? -1);
    expect(lines.every((at, i) => at > 0 && (i === 0 || at > (lines[i - 1] ?? 0)))).toBe(true);
    const [read] = parseResourceFiles(file ? [file] : []).manifests;
    const back = withFieldOrder(read?.body) as {
      nodes: { by_hand: { trigger: { input: Record<string, unknown> } } };
    };
    expect(back.nodes.by_hand.trigger.input["x-order"]).toEqual(ORDER);
  });
});
