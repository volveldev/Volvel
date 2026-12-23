// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { DiffView } from "./DiffView.tsx";

describe("the diff", () => {
  test("a long line wraps inside the box, indented past its marker, rather than running off to the side (#565)", () => {
    const long = `  description: "${"The visits of the old records database, copied nightly. ".repeat(4)}"`;
    render(
      <DiffView
        before=""
        after={`body:\n${long}`}
        beforeLabel="Nothing yet"
        afterLabel="The assistant's draft"
        testId="diff"
      />,
    );
    const box = screen.getByTestId("diff");
    expect(box.className).toContain("whitespace-pre-wrap");
    expect(box.className).toContain("[overflow-wrap:anywhere]");
    const line = [...box.children].find((one) => one.textContent?.includes("description"));
    expect(line?.textContent).toBe(`+ ${long}`);
    expect(line?.className).toMatch(/pl-\[2ch\] -indent-\[2ch\]/);
  });
});

test("#931: the empty line after a text's last line is not drawn, unless it is what differs", () => {
  const shown = (before: string, after: string) => {
    const { container, unmount } = render(
      <DiffView before={before} after={after} beforeLabel="Old" afterLabel="New" />,
    );
    const lines = [...container.querySelectorAll("pre > div")].map((one) => one.textContent);
    unmount();
    return lines;
  };
  expect(shown("", "title: Returns\n")).toEqual(["+ title: Returns"]);
  expect(shown("a", "a\n")).toEqual(["  a", "+ "]);
});
