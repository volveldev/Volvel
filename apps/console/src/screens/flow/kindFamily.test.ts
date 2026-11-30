import { readFileSync } from "node:fs";
import { FLOW_STEPS } from "@volvel/manifest";
import { expect, test } from "vitest";
import {
  chipFamily,
  FAMILY_OF_TYPE,
  familyOfKind,
  KIND_FAMILIES,
  KIND_INK,
  KIND_SOFT,
  kindColor,
  kindFamily,
  kindScope,
  STEP_KINDS,
} from "./stepKinds.ts";

test("every type of step has a colour family, and the design's are the ones it draws", () => {
  for (const type of Object.keys(FLOW_STEPS)) {
    expect(KIND_FAMILIES, type).toContain(kindFamily(type));
  }
  expect(Object.keys(FAMILY_OF_TYPE).sort()).toEqual(Object.keys(FLOW_STEPS).sort());
  expect(kindFamily("script")).toBe("script");
  expect(kindFamily("trigger")).toBe("start");
  expect(kindFamily("branch")).toBe("logic");
  expect(kindFamily("join")).toBe("logic");
  expect(kindFamily("foreach")).toBe("logic");
  expect(kindFamily("approval")).toBe("wait");
  expect(kindFamily("fail")).toBe("fail");
  expect(kindFamily("nothing")).toBeUndefined();
  expect(kindFamily(undefined)).toBeUndefined();
});

test("every kind the picker offers has a family, from the same table", () => {
  for (const kind of STEP_KINDS) {
    expect(KIND_FAMILIES, kind.label).toContain(familyOfKind(kind));
  }
});

test("a chip is the colour of where its value comes from", () => {
  const types: Record<string, string> = { quote: "script", route: "branch" };
  const typeOf = (name: string) => types[name];
  expect(chipFamily("trigger", typeOf)).toBe("start");
  expect(chipFamily("quote", typeOf)).toBe("script");
  expect(chipFamily("route", typeOf)).toBe("logic");
  expect(chipFamily("item", typeOf)).toBeUndefined();
});

test("a kind is marked for the stylesheet, lit only when asked", () => {
  expect(kindScope("logic")).toEqual({ "data-vx-kind": "logic" });
  expect(kindScope("logic", true)).toEqual({ "data-vx-kind": "logic", "data-vx-lit": "" });
  expect(kindScope(undefined)).toEqual({});
  expect(kindColor("start")).toEqual({
    ink: "var(--vx-kind-start)",
    soft: "var(--vx-kind-start-soft)",
  });
});

test("each family's classes and variables are the kit's tokens", () => {
  const tokens = readFileSync(
    new URL("../../../../../packages/ui/src/tokens.css", import.meta.url),
    "utf8",
  );
  for (const family of KIND_FAMILIES) {
    expect(KIND_INK[family]).toBe(`text-kind-${family}`);
    expect(KIND_SOFT[family]).toBe(`bg-kind-${family}-soft`);
    expect(tokens).toContain(`--color-kind-${family}: var(--vx-kind-${family});`);
    expect(tokens).toContain(`--color-kind-${family}-soft: var(--vx-kind-${family}-soft);`);
    expect(tokens).toContain(`[data-vx-kind="${family}"] {`);
  }
});
