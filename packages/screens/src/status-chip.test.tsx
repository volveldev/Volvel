// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { cellOf } from "../../widgets-core/views/cells.tsx";

afterEach(cleanup);

/**
 * #732: a status chip lines up with the text of its row. happy-dom draws nothing, so the classes
 * that do it are held here: the chip's baseline is its words' (the dot is centered apart), and its
 * height is a 16 px line and 3 px above and below, never a fixed box that rides low.
 */
test("a status chip sits on its words' baseline, in a table cell and a list of values", () => {
  const data = { rows: [], total: 0 } as never;
  const info = {
    name: "status",
    type: "enum",
    values: [{ value: "booked", label: "Booked", color: "#2563eb" }],
  } as never;
  for (const value of ["booked", ["booked", "booked"]]) {
    const { container, unmount } = render(
      <table>
        <tbody>
          <tr>
            <td>{cellOf({ column: "status" }, info, value, data)}</td>
          </tr>
        </tbody>
      </table>,
    );
    const chips = [...container.querySelectorAll<HTMLElement>("td span.rounded-full")].filter(
      (chip) => chip.textContent === "Booked",
    );
    expect(chips.length).toBeGreaterThan(0);
    for (const chip of chips) {
      expect(chip.className).toMatch(/\binline-flex\b/);
      expect(chip.className).toMatch(/\bitems-baseline\b/);
      expect(chip.className).toMatch(/\bleading-4\b/);
      expect(chip.className).not.toMatch(/\bh-\[|\bitems-center\b/);
      const dot = chip.querySelector("[aria-hidden='true']") as HTMLElement;
      expect(dot.className).toMatch(/\bself-center\b/);
    }
    unmount();
  }
  // A badge column (`as: "badge"`) draws the same chip.
  const { container } = render(
    <table>
      <tbody>
        <tr>
          <td>{cellOf({ column: "status", as: "badge" }, undefined, "Booked", data)}</td>
        </tr>
      </tbody>
    </table>,
  );
  expect(container.querySelector("td span.rounded-full")?.className).toMatch(/\bitems-baseline\b/);
});
