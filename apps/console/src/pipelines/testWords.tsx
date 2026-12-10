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

/**
 * A table a "Points to" test may name, with what is known of it (#715): its columns, which of
 * them hold one row each, and a derived table's key. A model not yet deployed has only its name.
 */
export interface TestTarget {
  name: string;
  /** Its columns, as `…/queries/schema` gives them; nothing while it has no table. */
  columns?: readonly { name: string; type?: string; unique?: boolean }[] | undefined;
  /** For a derived table whose model merges or keeps a history, its key's columns. */
  key?: readonly string[] | undefined;
  /** For a derived table, the model that builds it: its `id`s are new at each run. */
  builtBy?: string | null | undefined;
}

/** A column of a target that holds one row each: its key, or a unique column. */
export interface OneRowColumn {
  name: string;
  type?: string | undefined;
  why: "key" | "unique";
}

/**
 * The columns of a table that hold one row each, the likeliest to be pointed to first: a derived
 * table's key of one column; a table's `id`, its key; then each unique column. A derived table's
 * `id` comes last, as its rows are written again at each run.
 */
export function oneRowColumns(target: TestTarget): OneRowColumn[] {
  const typeOf = (name: string) =>
    name === "id" ? "uuid" : target.columns?.find((one) => one.name === name)?.type;
  const out: OneRowColumn[] = [];
  const add = (name: string, why: OneRowColumn["why"]) => {
    if (!out.some((one) => one.name === name)) out.push({ name, type: typeOf(name), why });
  };
  const key = target.key ?? [];
  if (key.length === 1 && key[0]) add(key[0], "key");
  if (!target.builtBy) add("id", "key");
  for (const column of target.columns ?? []) if (column.unique) add(column.name, "unique");
  add("id", "key");
  return out;
}

/** The family a column's type is compared in: a number is a number, whole or not. */
const family = (type: string | undefined) =>
  type === "integer" || type === "number" ? "number" : type;

/**
 * The column a new "Points to" test names on its target (#715): the one-row column of the
 * pointing column's type, the target's key first. A target whose columns are not known has none.
 */
export function pointedColumn(target: TestTarget, from?: TypedColumn): string | undefined {
  if (!target.columns && !target.key) return undefined;
  const candidates = oneRowColumns(target);
  const kind = family(from?.type);
  const typed =
    kind === undefined || kind === "unknown"
      ? candidates
      : candidates.filter((one) => one.type === undefined || family(one.type) === kind);
  return (typed[0] ?? candidates[0])?.name;
}

/**
 * Why the column a "Points to" test names on its target may not find one row, or nothing when it
 * does (#715): one that is not a key nor unique, or one the table does not have. Said before the
 * test is kept; nothing is said of a target whose columns are not known yet.
 */
export function pointedMisfit(target: TestTarget, to: string): "missing" | "many" | undefined {
  if (!target.columns) return undefined;
  if (oneRowColumns(target).some((one) => one.name === to)) return undefined;
  return target.columns.some((one) => one.name === to) ? "many" : "missing";
}

/** What `pointedMisfit` found, in words, with the names in the code face; nothing when it fits. */
export function PointedMisfitWords({ target, to }: { target: TestTarget; to: string }) {
  switch (pointedMisfit(target, to)) {
    case "missing":
      return (
        <>
          <Code>{target.name}</Code> has no column <Code>{to}</Code>, so a run would fail at this
          test.
        </>
      );
    case "many":
      return (
        <>
          <Code>{to}</Code> is not a key or a unique column of <Code>{target.name}</Code>: a value
          may match more than one of its rows, and passes when any of them holds it.
        </>
      );
    default:
      return null;
  }
}

/**
 * Whether a column holds a test of this kind already (#719). A column holds one of each of Not
 * empty, Unique (on it alone), One of and Points to: a second Not empty or Unique says nothing new,
 * and a second One of or Points to would say the column is two things. A Unique on several columns
 * is a test of its own, not the column's Unique.
 */
export function heldAlready(
  type: ModelTest["type"],
  column: string,
  tests: readonly ModelTest[],
): boolean {
  if (!column) return false;
  return tests.some((one) => {
    if (one.type !== type) return false;
    switch (one.type) {
      case "sql":
        return false;
      case "unique":
        return one.columns.length === 1 && one.columns[0] === column;
      default:
        return one.column === column;
    }
  });
}

/** Why a column is not offered for a kind of test, or nothing when it is (F12, #719). */
export function notOfferedWhy(
  type: ModelTest["type"],
  column: TypedColumn,
  tests: readonly ModelTest[],
): string | undefined {
  return (
    testMisfit(type, column) ??
    (heldAlready(type, column.name, tests) ? `it has a ${testKindLabel(type)} test` : undefined)
  );
}

/** One test's identity, for matching it to its results: the same shape is the same test. */
export const testKey = (test: ModelTest): string => JSON.stringify(test);
