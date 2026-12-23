import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { type ChartTokens, seriesColors } from "./chartTheme.ts";
import { colorDistance, contrastRatio } from "./contrast.ts";

/** The kit's color tokens for one scheme, read from its stylesheet. */
function kit(scheme: "light" | "dark"): ChartTokens {
  const css = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");
  const block = scheme === "light" ? /:root \{([^}]*)\}/ : /:root\[data-theme="dark"\] \{([^}]*)\}/;
  const found = Object.fromEntries(
    [...(block.exec(css)?.[1] ?? "").matchAll(/--vx-([a-z-]+):\s*(#[0-9a-f]{3,6});/gi)].map((m) => [
      m[1],
      m[2],
    ]),
  );
  const token = (name: string) => found[name] as string;
  return {
    ink: token("ink"),
    inkMuted: token("ink-muted"),
    line: token("line"),
    action: token("action"),
    actionSoft: token("action-soft"),
    attention: token("attention"),
    success: token("success"),
    danger: token("danger"),
    font: "x",
    surface: token("surface"),
  };
}

const USUAL = {
  light: ["#0b6b88", "#9a4707", "#6741d9", "#1b6e45", "#b3261e", "#2f5fd0", "#4b5666"],
  dark: ["#5cc2e6", "#f0a541", "#a78bfa", "#4fd1a5", "#ff8a8d", "#7aa7ff", "#9aa5b4"],
};

/** Brands of every hue, from gray to strong, as light and as dark as a brand is in each theme. */
function brands(scheme: "light" | "dark"): string[] {
  const hex = (h: number, s: number, l: number) => {
    const part = (n: number) => {
      const k = (n + h / 30) % 12;
      const value = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
      return Math.round(255 * value)
        .toString(16)
        .padStart(2, "0");
    };
    return `#${part(0)}${part(8)}${part(4)}`;
  };
  const found = [...USUAL[scheme].slice(1)];
  for (let hue = 0; hue < 360; hue += 10)
    for (const s of [0, 0.3, 0.6, 0.9])
      for (const l of scheme === "light" ? [0.15, 0.25, 0.35, 0.45] : [0.55, 0.65, 0.75, 0.85])
        found.push(hex(hue, s, l));
  return found;
}

describe.each(["light", "dark"] as const)("the colors of a chart's series, %s", (scheme) => {
  const tokens = kit(scheme);
  const usual = USUAL[scheme];

  test("without a brand, they are the kit's own", () => {
    expect(seriesColors(tokens)).toEqual(usual);
  });

  test("with a brand, no two in one chart look the same, and neighbours are easy to tell apart", () => {
    const wrong: string[] = [];
    for (const action of brands(scheme)) {
      const colors = seriesColors({ ...tokens, action });
      expect(colors[0]).toBe(action);
      // Enough of them that a chart does not soon start again with the first.
      expect(colors.length, action).toBeGreaterThanOrEqual(6);
      colors.forEach((one, i) => {
        if (i > 0) expect(contrastRatio(one, tokens.surface ?? "")).toBeGreaterThanOrEqual(3);
        colors.slice(i + 1).forEach((two, k) => {
          // The kit's own colors were chosen together, in this order.
          const own = i > 0 && usual.includes(one) && usual.includes(two);
          const wasBeside = usual.indexOf(two) === usual.indexOf(one) + 1;
          if (own && (k > 0 || wasBeside)) return;
          const apart = colorDistance(one, two) ?? 0;
          if (apart < (k === 0 ? 15 : 10))
            wrong.push(`${action}: ${one} ${two} ${apart.toFixed(1)}`);
        });
      });
    }
    expect(wrong).toEqual([]);
  });
});

test("Fernhill's green brand: Booked and No-show are not two greens", () => {
  const [booked, , , noShow] = seriesColors({ ...kit("light"), action: "#1f6f5c" });
  expect(booked).toBe("#1f6f5c");
  expect(noShow).toBe("#1a8fbd");
});

test("a token that is not a color a chart can measure leaves the others as they are", () => {
  expect(seriesColors({ ...kit("light"), action: "" })).toEqual(USUAL.light.slice(1));
});
