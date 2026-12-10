/**
 * A model's tests in words (#683): each test as a sentence, its kind as a tag, and which columns a
 * kind of test fits. One wording for the model's Tests tab, the Columns tab (#682), a run's page
 * and a derived table's Tests (POLISH-002, POLISH-013).
 */
import { Tooltip } from "@volvel/ui";
import type { ReactNode } from "react";
import { Code } from "../kit/status.tsx";
import { type ModelTest, orList, VALUES_SAID } from "./model.ts";

/** The kinds of test, in the order `+ Test` offers them, by the names their tags say. */
export const TEST_KINDS: readonly { type: ModelTest["type"]; label: string }[] = [
  { type: "not_null", label: "Not empty" },
  { type: "unique", label: "Unique" },
  { type: "accepted_values", label: "One of" },
  { type: "references", label: "Points to" },
  { type: "sql", label: "SQL" },
];

/** "Not empty", "Unique", "One of", "Points to", "SQL": a kind of test's name. */
export const testKindLabel = (type: ModelTest["type"]): string =>
  TEST_KINDS.find((one) => one.type === type)?.label ?? type;

/** A test's kind, as the small tag at the end of its row. */
export function TestKindTag({ type }: { type: ModelTest["type"] }) {
  return (
    <span
      data-test-kind={type}
      className="inline-flex shrink-0 items-center whitespace-nowrap rounded-inner border border-line px-1.5 py-0.5 text-meta text-ink-muted"
    >
      {testKindLabel(type)}
    </span>
  );
}

/** A column's name, or what stands for it while none is chosen. */
const columnOf = (name: string, none = "The column") => (name ? <Code>{name}</Code> : none);

/**
 * A test as a sentence, with its columns in the code face: "`day` is never empty", "Each `day` +
 * `clinic` appears once", "`clinic` is northside, riverside or hilltop". The words are
 * `testText`'s, so a screen reader and a search read the same.
 */
export function TestSentence({ test }: { test: ModelTest }): ReactNode {
  switch (test.type) {
    case "not_null":
      return <>{columnOf(test.column)} is never empty</>;
    case "unique": {
      const columns = test.columns.filter(Boolean);
      return (
        <>
          Each{" "}
          {columns.length === 0
            ? "value"
            : columns.map((name, at) => (
                <span key={name}>
                  {at > 0 ? " + " : ""}
                  <Code>{name}</Code>
                </span>
              ))}{" "}
          appears once
        </>
      );
    }
    case "accepted_values":
      return test.values.length > VALUES_SAID ? (
        <>
          {columnOf(test.column)} is one of{" "}
          <Tooltip label={orList(test.values)} tapToShow>
            <button
              type="button"
              className="cursor-help border-0 border-ink-subtle border-b border-dotted bg-transparent p-0 text-inherit"
            >
              {test.values.length} values
            </button>
          </Tooltip>
        </>
      ) : (
        <>
          {columnOf(test.column)} is {orList(test.values) || "one of a list"}
        </>
      );
    case "references":
      return test.to && test.to !== "id" ? (
        <>
          {columnOf(test.column)} is the <Code>{test.to}</Code> of a row of{" "}
          {test.table ? <Code>{test.table}</Code> : "another table"}
        </>
      ) : (
        <>
          {columnOf(test.column)} is a row of{" "}
          {test.table ? <Code>{test.table}</Code> : "another table"}
        </>
      );
    case "sql":
      return <>{test.description || test.name || "A test in SQL"}</>;
  }
}

/** The types a column may be, as the preview or the derived table's catalog says them. */
export interface TypedColumn {
  name: string;
  type?: string | undefined;
}

const NOT_KEYS = new Set(["json", "list", "file"]);
const LISTABLE = new Set(["text", "number", "integer", "boolean", "unknown"]);
const POINTING = new Set(["text", "uuid", "integer", "number", "unknown"]);

/**
 * Why a kind of test does not fit a column, or nothing when it does (F12): a JSON value is never
 * unique, a time is not one of a list, a boolean does not point to a row. A column whose type is
 * not known yet fits: the check says if it does not.
 */
export function testMisfit(type: ModelTest["type"], column: TypedColumn): string | undefined {
  const kind = column.type;
  if (kind === undefined) return undefined;
  switch (type) {
    case "unique":
      return NOT_KEYS.has(kind) ? `a ${kind} is not compared` : undefined;
    case "accepted_values":
      return LISTABLE.has(kind) ? undefined : `a ${kind} is not one of a list`;
    case "references":
      return POINTING.has(kind) ? undefined : `a ${kind} does not point to a row`;
    default:
      return undefined;
  }
}

/** One test's identity, for matching it to its results: the same shape is the same test. */
export const testKey = (test: ModelTest): string => JSON.stringify(test);
