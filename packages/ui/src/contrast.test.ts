import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { CONTRAST_NEEDED, contrastRatio, parseColor } from "./contrast.ts";

/** The kit's color tokens for one scheme, read from its stylesheet. */
function tokens(block: "light" | "dark"): Record<string, string> {
  const css = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");
  const body =
    block === "light"
      ? (/:root \{([^}]*)\}/.exec(css)?.[1] ?? "")
      : (/:root\[data-theme="dark"\] \{([^}]*)\}/.exec(css)?.[1] ?? "");
  return Object.fromEntries(
    [...body.matchAll(/--vx-([a-z-]+):\s*(#[0-9a-f]{3,6});/gi)].map((m) => [m[1], m[2]]),
  ) as Record<string, string>;
}

test("contrast is measured as WCAG does", () => {
  expect(contrastRatio("#000", "#fff")).toBeCloseTo(21, 5);
  expect(contrastRatio("#ffffff", "#ffffff")).toBe(1);
  expect(contrastRatio("#687485", "#eef1f4")).toBeCloseTo(4.19, 2);
  expect(contrastRatio("rgb(0, 0, 0)", "#ffffff")).toBeCloseTo(21, 5);
  expect(contrastRatio("var(--ink)", "#fff")).toBeUndefined();
});

test("any CSS color is read, and one with some transparency is laid over its ground (GOV-22)", () => {
  expect(contrastRatio("white", "white")).toBe(1);
  expect(contrastRatio("white", "#ffffff")).toBe(1);
  expect(contrastRatio("black", "white")).toBeCloseTo(21, 5);
  expect(contrastRatio("hsl(0 0% 100%)", "#ffffff")).toBeCloseTo(1, 5);
  expect(contrastRatio("hsl(0, 0%, 0%)", "#fff")).toBeCloseTo(21, 5);
  expect(contrastRatio("#000000ff", "#fff")).toBeCloseTo(21, 5);
  // A faint black over white is a light gray, not black.
  expect(contrastRatio("rgba(0,0,0,0.05)", "#ffffff") as number).toBeLessThan(1.2);
  expect(contrastRatio("rgb(0 0 0 / 5%)", "#ffffff") as number).toBeLessThan(1.2);
  expect(contrastRatio("#0000000d", "#ffffff") as number).toBeLessThan(1.2);
  expect(parseColor("rgb(100%, 0%, 0%)")).toEqual({ r: 255, g: 0, b: 0, a: 1 });
  expect(parseColor("hsl(120, 100%, 25%)")).toMatchObject({ r: 0, g: 128, b: 0 });
  expect(parseColor("color-mix(in srgb, red, blue)")).toBeUndefined();
  expect(parseColor("not a color")).toBeUndefined();
  expect(parseColor("rgb( 255 , 0 ,0 )")).toEqual({ r: 255, g: 0, b: 0, a: 1 });
  expect(parseColor("rgb(255 0 0 / 50%)")).toEqual({ r: 255, g: 0, b: 0, a: 0.5 });
  expect(parseColor("rgb(255, 0)")).toBeUndefined();
});

// The text and surface pairs the design system holds to WCAG AA contrast.
const TEXT = ["ink", "ink-muted", "ink-subtle"];
describe.each([
  ["light", ["canvas", "surface", "sunken", "structure", "selected"], ["attention", "success"]],
  ["dark", ["canvas", "surface", "sunken", "raised", "selected"], []],
] as const)("the %s theme", (scheme, grounds, status) => {
  const values = tokens(scheme);
  test.each(grounds)("text and status words are readable on %s", (ground) => {
    for (const ink of [...TEXT, ...status]) {
      const ratio = contrastRatio(values[ink] as string, values[ground] as string) as number;
      expect({ ink, ground, ratio: Number(ratio.toFixed(2)) }).toEqual({
        ink,
        ground,
        ratio: expect.toSatisfy((r: number) => r >= CONTRAST_NEEDED.text),
      });
    }
  });
  test.each(grounds)("the edge of a control stands out on %s", (ground) => {
    const ratio = contrastRatio(values["line-control"] as string, values[ground] as string);
    expect(ratio).toBeGreaterThanOrEqual(CONTRAST_NEEDED.edge);
  });
  test.each([
    "canvas",
    "surface",
    "raised",
    "sunken",
    "structure",
    "selected",
    "action-soft",
    "attention-soft",
    "danger-soft",
    "success-soft",
  ])("a button's edge stands out on %s, and a secondary's more than a ghost's (#736)", (ground) => {
    // `line-button` is `line-control` mixed 30% toward `ink` (tokens.css, `--color-line-button`).
    const mix = (a: string, b: string, part: number) =>
      `#${[1, 3, 5]
        .map((at) => {
          const one = Number.parseInt(a.slice(at, at + 2), 16);
          const two = Number.parseInt(b.slice(at, at + 2), 16);
          return Math.round(one * (1 - part) + two * part)
            .toString(16)
            .padStart(2, "0");
        })
        .join("")}`;
    const on = values[ground] as string;
    const ghost = contrastRatio(values["line-control"] as string, on) as number;
    const secondary = contrastRatio(
      mix(values["line-control"] as string, values.ink as string, 0.3),
      on,
    ) as number;
    const danger = contrastRatio(values.danger as string, on) as number;
    expect(ghost).toBeGreaterThanOrEqual(CONTRAST_NEEDED.edge);
    expect(secondary).toBeGreaterThan(ghost);
    expect(danger).toBeGreaterThanOrEqual(CONTRAST_NEEDED.edge);
  });
  if (scheme === "light") {
    test("status words are readable on their own soft backgrounds", () => {
      for (const tone of ["attention", "success", "danger"]) {
        const ratio = contrastRatio(values[tone] as string, values[`${tone}-soft`] as string);
        expect(ratio, tone).toBeGreaterThanOrEqual(CONTRAST_NEEDED.text);
      }
    });
  }
});

/** The step-kind colours for one scheme (#218), which sit beside the brand's, not in its blocks. */
function kinds(block: "light" | "dark"): Record<string, string> {
  const css = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");
  const body =
    block === "light"
      ? (/\nhtml \{(\s*--vx-kind-[^}]*)\}/.exec(css)?.[1] ?? "")
      : (/\nhtml\[data-theme="dark"\] \{(\s*--vx-kind-[^}]*)\}/.exec(css)?.[1] ?? "");
  return Object.fromEntries(
    [...body.matchAll(/--vx-kind-([a-z-]+):\s*(#[0-9a-f]{3,6});/gi)].map((m) => [m[1], m[2]]),
  ) as Record<string, string>;
}

describe.each([
  ["light", ["raised", "surface", "sunken", "canvas", "selected"]],
  ["dark", ["raised", "surface", "sunken", "canvas", "selected"]],
] as const)("a step kind's colour in the %s theme", (scheme, grounds) => {
  const values = tokens(scheme);
  const kind = kinds(scheme);
  const families = ["start", "script", "logic", "wait", "flow", "fail"];
  test("every family has an ink and a soft", () => {
    expect(Object.keys(kind).sort()).toEqual(
      families.flatMap((one) => [one, `${one}-soft`]).sort(),
    );
  });
  test.each(families)("%s reads on every surface and on its own soft", (family) => {
    for (const ground of [...grounds.map((one) => values[one] as string), kind[`${family}-soft`]]) {
      const ratio = contrastRatio(kind[family] as string, ground as string) as number;
      expect({ family, ground, ratio: Number(ratio.toFixed(2)) }).toEqual({
        family,
        ground,
        ratio: expect.toSatisfy((r: number) => r >= CONTRAST_NEEDED.text),
      });
    }
  });
  test("the dark values are written the same for the system's dark and a chosen dark", () => {
    if (scheme === "light") return;
    const css = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");
    const system = /html:not\(\[data-theme="light"\]\) \{(\s*--vx-kind-[^}]*)\}/.exec(css)?.[1];
    const chosen = /\nhtml\[data-theme="dark"\] \{(\s*--vx-kind-[^}]*)\}/.exec(css)?.[1];
    expect(system?.replace(/\s+/g, " ").trim()).toBe(chosen?.replace(/\s+/g, " ").trim());
  });
});

// An icon-only button has no outline at rest (#788). Its icon (`ink-muted`) says it is a button;
// pointed at, open or pressed it gets the ghost's edge (`line-control`); focused, the focus ring.
// Each stands out 3:1 or more against canvas, surface and raised (WCAG 1.4.11).
describe.each(["light", "dark"] as const)("an icon-only button in the %s theme", (scheme) => {
  const values = tokens(scheme);
  test.each(["canvas", "surface", "raised"])("each of its states stands out on %s", (ground) => {
    for (const mark of ["ink-muted", "line-control", "focus"]) {
      const ratio = contrastRatio(values[mark] as string, values[ground] as string) as number;
      expect({ mark, ground, ratio: Number(ratio.toFixed(2)) }).toEqual({
        mark,
        ground,
        ratio: expect.toSatisfy((r: number) => r >= CONTRAST_NEEDED.edge),
      });
    }
  });
});

describe("text on a colour its author chose", () => {
  test("black or white, whichever reads better, always reaches what text needs", async () => {
    const { readableOn } = await import("./Badge.tsx");
    expect(readableOn("#000000")).toBe("#ffffff");
    expect(readableOn("#ffffff")).toBe("#000000");
    expect(readableOn("#2563eb")).toBe("#ffffff");
    expect(readableOn("#d97706")).toBe("#000000");
    // Every colour: stepped through the cube, the better of the two is never short of 4.5 to 1.
    let least = 21;
    for (let r = 0; r < 256; r += 15) {
      for (let g = 0; g < 256; g += 15) {
        for (let b = 0; b < 256; b += 15) {
          const color = `#${[r, g, b].map((one) => one.toString(16).padStart(2, "0")).join("")}`;
          least = Math.min(least, contrastRatio(color, readableOn(color)) as number);
        }
      }
    }
    expect(least).toBeGreaterThanOrEqual(CONTRAST_NEEDED.text);
  });
});
