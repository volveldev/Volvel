import { describe, expect, test } from "vitest";
import { detailProblems, readDetail, writeDetail } from "./FlowApproval.tsx";

const FERNHILL =
  "{'clinic': trigger.clinic, 'item': trigger.item, 'quantity': trigger.quantity, 'total': steps.quote.output.amount, 'on_hand': trigger.on_hand}";

describe("an approval's detail as a list of fields", () => {
  test("Fernhill's detail is five rows, and writes back as it was", () => {
    const rows = readDetail(FERNHILL);
    expect(rows?.map((row) => row.label)).toEqual([
      "clinic",
      "item",
      "quantity",
      "total",
      "on_hand",
    ]);
    expect(rows?.[3]?.value).toBe("steps.quote.output.amount");
    expect(writeDetail(rows ?? [])).toBe(FERNHILL);
  });

  test("a value keeps what it was, calls, operators and a closing parenthesis included", () => {
    const text = `{"Total": (quote.amount * 2) + (1), 'Ok': size(a) > 1 ? 'x, y' : f(b), 'List': [1, 2]}`;
    const rows = readDetail(text);
    expect(rows).toEqual([
      { label: "Total", value: "(quote.amount * 2) + (1)" },
      { label: "Ok", value: "size(a) > 1 ? 'x, y' : f(b)" },
      { label: "List", value: "[1, 2]" },
    ]);
    expect(readDetail(writeDetail(rows ?? []))).toEqual(rows);
  });

  test("a label with a quote or a backslash is kept", () => {
    const rows = [{ label: "Patient's \\ name", value: "trigger.name" }];
    expect(readDetail(writeDetail(rows))).toEqual(rows);
  });

  test("no detail is no rows, and no rows is no detail", () => {
    expect(readDetail(undefined)).toEqual([]);
    expect(readDetail("  ")).toEqual([]);
    expect(readDetail("{}")).toEqual([]);
    expect(writeDetail([])).toBeUndefined();
  });

  test("anything that is not a map of plain keys is left alone", () => {
    expect(readDetail("trigger.detail")).toBeNull();
    expect(readDetail("{'a': 1}.a")).toBeNull();
    expect(readDetail("({'a': 1})")).toBeNull();
    expect(readDetail("{'a': 1} + {'b': 2}")).toBeNull();
    expect(readDetail("{trigger.key: 1}")).toBeNull();
    expect(readDetail("{k: 1}")).toBeNull();
    expect(readDetail("{'a': ")).toBeNull();
    const many = Array.from({ length: 51 }, (_, n) => `'k${n}': 1`).join(", ");
    expect(readDetail(`{${many}}`)).toBeNull();
  });

  test("a row with no value yet is written as empty text and read back as empty", () => {
    expect(writeDetail([{ label: "Clinic", value: "" }])).toBe("{'Clinic': ''}");
    expect(readDetail("{'Clinic': ''}")).toEqual([{ label: "Clinic", value: "" }]);
  });

  test("an empty label, a label twice and a value not yet chosen are problems", () => {
    const found = detailProblems("approve", {
      detail: "{'': a, 'Clinic': a, 'Clinic': b, 'Item': ''}",
    }).map((one) => one.message);
    expect(found).toEqual([
      "approve shows the approver a field with no label.",
      'approve shows the approver "Clinic" twice. Each field needs its own label.',
      'approve shows the approver "Item" with no value yet.',
    ]);
    expect(detailProblems("approve", { detail: FERNHILL })).toEqual([]);
    expect(detailProblems("approve", { detail: "trigger.x" })).toEqual([]);
  });
});
