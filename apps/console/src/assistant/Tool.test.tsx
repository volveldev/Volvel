// @vitest-environment happy-dom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { show } from "../testing.tsx";
import { resultSummary, Tool } from "./Tool.tsx";

afterEach(cleanup);

describe("a refused tool's line (#641)", () => {
  const words =
    'No worker of the "lab" pool is online to read "old-records". Start one, then try again.';
  const result = {
    error: words,
    guidance:
      "Tell the person this once, and do not read this source again until they say a worker is running.",
  };

  test("What came back is the person's words, never the model's guidance", () => {
    expect(resultSummary(result)).toBe(words);
    show(
      <Tool
        call={{
          id: "c1",
          name: "read_rows",
          words: "Read rows of `visit` in the data source `old-records`",
          state: "failed",
          input: { source: "old-records", table: "visit" },
          result,
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Read rows of/ }));
    expect(screen.getByText(words)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/do not read this source again/);
  });
});
