import { describe, expect, test } from "vitest";
import { firstLine, headingProblems, readChangesets } from "./changeset-headings.mjs";

const FRONT = '---\n"@volvel/sdk": patch\n---\n';
const one = (text, name = "a-change.md") => [{ name, text }];

describe("each changeset's text starts under a heading for its reader", () => {
  test("in this repository", () => {
    expect(headingProblems(readChangesets())).toEqual([]);
  });

  test.each(["### For operators", "### For tenant developers"])("%s passes", (heading) => {
    expect(headingProblems(one(`${FRONT}\n${heading}\n\n- **A change.** Text.\n`))).toEqual([]);
    const windows = `${FRONT}\n${heading}\n\n- **A change.**\n`.replaceAll("\n", "\r\n");
    expect(headingProblems(one(windows))).toEqual([]);
  });

  test("text before the first heading fails, with the file and what to do", () => {
    const problems = headingProblems(
      one(`${FRONT}\n- **A change.** Text.\n\n### For tenant developers\n\n- More.\n`),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(
      '.changeset/a-change.md: the text starts with "- **A change.** Text."',
    );
    expect(problems[0]).toContain('"### For operators"');
    expect(problems[0]).toContain('"### For tenant developers"');
  });

  test.each(["### For developers", "### for operators", "## For operators", "### Changes"])(
    "another heading, %s, fails",
    (heading) => {
      expect(headingProblems(one(`${FRONT}\n${heading}\n\n- Text.\n`))).toHaveLength(1);
    },
  );

  test("a changeset without text passes, for it says nothing in the notes", () => {
    expect(headingProblems(one("---\n---\n"))).toEqual([]);
  });

  test("the front matter ends at its own line, not at a rule in the text", () => {
    expect(firstLine(`${FRONT}\nText.\n\n---\n\n### For operators\n`)).toBe("Text.");
  });

  test("a listed changeset passes, and one that is not there is no problem", () => {
    const text = `${FRONT}\n- Text.\n`;
    expect(headingProblems(one(text, "old.md"), ["old.md", "not-here.md"])).toEqual([]);
    expect(headingProblems(one(text, "new.md"), ["old.md", "not-here.md"])).toHaveLength(1);
  });
});
