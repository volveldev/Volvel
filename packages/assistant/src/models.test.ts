import { describe, expect, test } from "vitest";
import { pickerModels } from "./models.js";
import { SCRIPTED_MODELS } from "./scripted.js";

describe("the models a tenant admin chooses from (#355)", () => {
  test("only those that chat, the suggested one first, then the provider's order", () => {
    expect(pickerModels(SCRIPTED_MODELS)).toEqual([
      { id: "scripted-quick", name: "Scripted, quick", suggested: true },
      { id: "scripted-thorough", name: "Scripted, thorough" },
    ]);
  });

  test("the model already chosen stays, even one that cannot chat", () => {
    expect(pickerModels(SCRIPTED_MODELS, "scripted-voice").map((one) => one.id)).toEqual([
      "scripted-quick",
      "scripted-thorough",
      "scripted-voice",
    ]);
    // A chosen model the provider no longer lists is not invented: the screen says it is gone.
    expect(pickerModels(SCRIPTED_MODELS, "scripted-gone").map((one) => one.id)).toEqual([
      "scripted-quick",
      "scripted-thorough",
    ]);
  });

  test("a name given to more than one model is said with its id; a unique one is left alone", () => {
    expect(
      pickerModels([
        { id: "a-1", name: "Alpha" },
        { id: "a-2", name: "Alpha" },
        { id: "b", name: "Beta" },
        { id: "c", name: "c" },
        { id: "c", name: "c" },
      ]).map((one) => one.name),
    ).toEqual(["Alpha (a-1)", "Alpha (a-2)", "Beta", "c", "c"]);
  });
});
