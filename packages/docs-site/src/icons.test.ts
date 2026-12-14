import { describe, expect, test } from "vitest";
import { DOCS_ICON_NAMES, icon, iconParts } from "./icons.js";

describe("an icon's parts", () => {
  test("are the elements of its markup, with every attribute, for every icon", () => {
    for (const name of DOCS_ICON_NAMES) {
      const parts = iconParts(name);
      const markup = icon(name);
      expect(parts.length, name).toBe(markup.match(/<(?!svg|\/)[a-z]+/g)?.length);
      for (const part of parts) {
        const attributes = Object.entries(part.attributes)
          .map(([key, value]) => ` ${key}="${value}"`)
          .join("");
        expect(markup, name).toContain(`<${part.tag}${attributes}`);
      }
    }
  });

  test("are none for a name the site does not know", () => {
    expect(iconParts("repeat")).toEqual([]);
    expect(iconParts(undefined)).toEqual([]);
    expect(iconParts("x")).toEqual([
      { tag: "path", attributes: { d: "M18 6 6 18" } },
      { tag: "path", attributes: { d: "m6 6 12 12" } },
    ]);
  });
});
