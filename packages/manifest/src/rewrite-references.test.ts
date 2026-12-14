import { describe, expect, test } from "vitest";
import { rewriteReferences } from "./references.js";

describe("rewriteReferences", () => {
  const moved = new Map([
    ["inventory/quote", "stock/quote"],
    ["inventory/check", "stock/check"],
  ]);

  test("rewrites a field that names a moved path, and says where", () => {
    const { body, rewritten } = rewriteReferences(
      {
        nodes: [
          { id: "a", type: "script", script: "inventory/quote" },
          { id: "b", target: { kind: "script", path: "inventory/check" } },
        ],
        description: "Calls inventory/quote first.",
      },
      moved,
    );
    expect(body).toEqual({
      nodes: [
        { id: "a", type: "script", script: "stock/quote" },
        { id: "b", target: { kind: "script", path: "stock/check" } },
      ],
      description: "Calls inventory/quote first.",
    });
    expect(rewritten).toEqual([
      { where: "/nodes/0/script", from: "inventory/quote", to: "stock/quote" },
      { where: "/nodes/1/target/path", from: "inventory/check", to: "stock/check" },
    ]);
  });

  test("leaves a body that names nothing moved as it is", () => {
    const body = { script: "billing/charge", label: "inventory/quote" };
    expect(rewriteReferences(body, moved)).toEqual({ body, rewritten: [] });
  });
});
