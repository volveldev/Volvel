// @vitest-environment happy-dom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { Button, IconButton, iconClassesOf } from "./Button.tsx";

afterEach(cleanup);

const words = (className: string) => className.split(/\s+/);

test("an icon-only button has no outline at rest; a button with words keeps its own (#788, #736)", () => {
  render(
    <>
      <IconButton label="Close the panel">
        <svg aria-hidden="true" />
      </IconButton>
      <Button variant="quiet">Rename</Button>
    </>,
  );
  const icon = words(screen.getByRole("button", { name: "Close the panel" }).className);
  expect(icon).toContain("border-transparent");
  expect(icon).not.toContain("border-line-control");
  // Pointed at, open or pressed, it shows the ghost's edge, 3:1 against what is next to it.
  for (const state of ["hover", "aria-expanded", "aria-pressed"]) {
    expect(icon).toContain(`${state}:border-line-control`);
  }
  expect(icon).toContain("hover:bg-hover");
  const named = words(screen.getByRole("button", { name: "Rename" }).className);
  expect(named).toContain("border-line-control");
  expect(named).not.toContain("border-transparent");
});

test("its label is its name; a toggle is heard as pressed", () => {
  render(
    <IconButton label="Wrap long lines" pressed>
      <svg aria-hidden="true" />
    </IconButton>,
  );
  const wrap = screen.getByRole("button", { name: "Wrap long lines" });
  expect(wrap.getAttribute("aria-pressed")).toBe("true");
});

test("an icon-only button with no name is refused", () => {
  expect(() =>
    render(
      <IconButton label=" ">
        <svg aria-hidden="true" />
      </IconButton>,
    ),
  ).toThrow(/needs a label/);
});

test("danger and primary icon-only buttons keep a look of their own", () => {
  expect(words(iconClassesOf("danger"))).toContain("border-danger");
  expect(words(iconClassesOf("primary"))).toContain("bg-action");
  expect(words(iconClassesOf("quiet", "regular"))).toContain("aspect-square");
});
