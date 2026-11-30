import { checkExpression, type ScopeKind, type ScopeType } from "@volvel/manifest";
import type { CelSource } from "../editor/celCompletion.ts";
import { describeType, type SampleData, sampleText, valueAtPath } from "./celScope.ts";

/**
 * What the expression field's picker offers (#220, board 10's middle panel): every value in reach,
 * sorted by whether it fits the kind the field takes. Worked out without a page, so it is tested
 * as a function. The same rule puts what fits first in the editor's completion (`celItems`).
 */

/** How a kind of value is named in the picker's groups and its title (POLISH-009). */
export interface KindWords {
  /** The group's name: "Lists". */
  plural: string;
  /** One of them, after a verb: "a list". */
  one: string;
}

const KIND_WORDS: Partial<Record<ScopeKind, KindWords>> = {
  list: { plural: "Lists", one: "a list" },
  bool: { plural: "Yes/no values", one: "a yes/no value" },
  double: { plural: "Numbers", one: "a number" },
  string: { plural: "Text", one: "text" },
  timestamp: { plural: "Dates and times", one: "a date and time" },
  object: { plural: "Objects", one: "an object" },
};

/** The words for the kind a field takes. A field that takes any value is "Data", "a value". */
export function kindWords(kind: ScopeKind | undefined): KindWords {
  return (kind && KIND_WORDS[kind]) || { plural: "Data", one: "a value" };
}

/** Whether a field of this kind sorts what is offered at all: one that takes anything does not. */
export const sortsByKind = (kind: ScopeKind | undefined): kind is ScopeKind =>
  kind !== undefined && kind !== "any" && KIND_WORDS[kind] !== undefined;

/** A type in a word or two: "text", "list of number". */
export const shortType = (type: ScopeType | undefined) =>
  describeType(type).replace(/ \(.*\)$/, "");

/** One value the picker offers. */
export interface PickEntry {
  /** As the field writes it: `quote.lines`. */
  path: string;
  type: ScopeType;
  /** It can be chosen: it gives the kind the field takes, and reading it is safe. */
  fits: boolean;
  /** Why it does not fit, in a word or two: its kind ("text"), or "may be missing". */
  reason?: string | undefined;
  /** What it held in the run or sample, or its type when nothing did: `= "AMX-250"`, `3 items in the last test run`, `text`. */
  note: string;
}

const PLAIN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** How deep the picker looks into objects. */
const DEPTH = 4;

/** What a value held, as the line on the right of its row and its chip. */
export function sampleNote(
  path: string,
  type: ScopeType | undefined,
  samples: SampleData | undefined,
) {
  const value = valueAtPath(path, samples);
  if (value === undefined) return type && type.kind !== "any" ? shortType(type) : "";
  if (Array.isArray(value)) {
    const count = `${value.length} ${value.length === 1 ? "item" : "items"}`;
    return samples?.from ? `${count} in ${samples.from}` : count;
  }
  if (typeof value === "object" && value !== null) return "= {…}";
  return `= ${sampleText(value, 28)}`;
}

/** The short line beside a chip in the field: the sample, or the type, and never where it came from. */
export function chipNote(
  path: string,
  type: ScopeType | undefined,
  samples: SampleData | undefined,
) {
  const value = valueAtPath(path, samples);
  if (Array.isArray(value)) return `= ${value.length} ${value.length === 1 ? "item" : "items"}`;
  return sampleNote(path, type, samples);
}

/** Every value in reach, whole objects only where the field takes one. `steps` is the long way of writing the short names. */
function candidates(source: CelSource, expect: ScopeKind | undefined) {
  const found: { path: string; type: ScopeType }[] = [];
  const takesObjects = !sortsByKind(expect) || expect === "object";
  const visit = (path: string, type: ScopeType, depth: number) => {
    if (type.kind !== "object") {
      found.push({ path, type });
      return;
    }
    if (takesObjects || Object.keys(type.fields).length === 0) found.push({ path, type });
    if (depth >= DEPTH) return;
    for (const [name, field] of Object.entries(type.fields)) {
      // A name that is not a plain word is read with brackets.
      visit(
        PLAIN_NAME.test(name) ? `${path}.${name}` : `${path}['${name}']`,
        field.type,
        depth + 1,
      );
    }
  };
  for (const [name, root] of Object.entries(source.scope.roots)) {
    if (name === "steps") continue;
    visit(name, root.type, 0);
  }
  return found;
}

/**
 * What the picker lists: what fits the kind the field takes, in the order of the scope, and what
 * does not, each with its reason. Whether a value fits is the checker's answer, the same the box
 * underlines with, so nothing chosen here is then marked wrong.
 */
export function pickEntries(
  source: CelSource,
  expect: ScopeKind | undefined,
): { fits: PickEntry[]; others: PickEntry[] } {
  const fits: PickEntry[] = [];
  const others: PickEntry[] = [];
  const wanted = sortsByKind(expect) ? expect : undefined;
  for (const { path, type } of candidates(source, expect)) {
    const { diagnostics } = checkExpression(path, source.scope, wanted ? { expect: wanted } : {});
    const error = diagnostics.find((one) => one.severity === "error");
    const note = sampleNote(path, type, source.samples);
    if (!error) {
      fits.push({ path, type, fits: true, note });
      continue;
    }
    // Of the kind wanted, it is greyed only because it may not be there.
    const reason =
      (!wanted || type.kind === wanted) &&
      diagnostics.some((one) => one.code === "optional_field" || one.code === "start_missing")
        ? "may be missing"
        : shortType(type);
    others.push({ path, type, fits: false, reason, note });
  }
  return { fits, others };
}

/** Whether an entry has the words searched for, in its path or as its chip reads (`quote · lines`). */
export function entryMatches(entry: PickEntry, words: string): boolean {
  const wanted = words.trim().toLowerCase();
  if (!wanted) return true;
  const path = entry.path.toLowerCase();
  return path.includes(wanted) || path.replace(/\./g, " · ").includes(wanted);
}

/** A text value as an expression writes it: `"AMX-250"`. JSON's escapes are CEL's. */
export const textLiteral = (words: string) => JSON.stringify(words);
