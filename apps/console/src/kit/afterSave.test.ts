import { expect, test } from "vitest";
import { fieldsSavedUnlessChanged, savedUnlessChanged } from "./afterSave.ts";

test("a value that is still what was sent becomes what was saved, and a newer one stays", () => {
  expect(savedUnlessChanged(" Acme ", "Acme")(" Acme ")).toBe("Acme");
  expect(savedUnlessChanged("Acme", "Acme")("Acme Corp")).toBe("Acme Corp");
  // Emptied meanwhile is a change too.
  expect(savedUnlessChanged<string | undefined>("Acme", undefined)("")).toBe("");
  // A list is compared by what is in it.
  expect(savedUnlessChanged<string[] | undefined>(["a"], undefined)(["a"])).toBeUndefined();
});

test("a form is looked at field by field: only what is still what was sent is cleared", () => {
  type Form = { runs?: string; events?: string; audit?: string };
  const sent: Form = { runs: "90", events: "45" };
  const after = fieldsSavedUnlessChanged<Form>(sent, {});
  expect(after(sent)).toEqual({});
  expect(after({ runs: "120", events: "45", audit: "100" })).toEqual({ runs: "120", audit: "100" });
});

test("a secret is emptied once it is saved, unless another was typed meanwhile", () => {
  const after = fieldsSavedUnlessChanged({ key: "sk-1" }, { key: "" });
  expect(after({ key: "sk-1" })).toEqual({ key: "" });
  expect(after({ key: "sk-2" })).toEqual({ key: "sk-2" });
});

test("a field that was taken away meanwhile stays away, and one the server added is shown", () => {
  type Colors = Record<string, string>;
  const after = fieldsSavedUnlessChanged<Colors>(
    { accent: "#111", ink: "#222" },
    { accent: "#111", ink: "#222", page: "#fff" },
  );
  expect(after({ ink: "#222" })).toEqual({ ink: "#222", page: "#fff" });
});
