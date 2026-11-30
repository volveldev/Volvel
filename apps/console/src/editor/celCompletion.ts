import {
  type CheckOptions,
  type Completion,
  checkExpression,
  completionsAt,
  EXPRESSION_FUNCTIONS,
  type FlowScope,
  type ScopeKind,
  type SourceRange,
} from "@volvel/manifest";
import { kindWords, shortType, sortsByKind } from "../kit/celPick.ts";
import { describeType, type SampleData, sampleText, valueAtPath } from "../kit/celScope.ts";

/**
 * What the CEL editor shows, worked out without Monaco so that it is tested as a function: the
 * completions at a place, the hover over a name, and the markers of an expression. The Monaco
 * side (`cel.ts`) only maps these to its own shapes.
 */

export type CelItemKind = Completion["kind"];

export interface CelItem {
  label: string;
  kind: CelItemKind;
  /** The type, in words, with "optional" when it may be absent. */
  detail: string;
  /** The description, and the sample under it. */
  documentation: string;
  /** The sample as a short line, drawn at the end of the row; none when there is no sample. */
  sample?: string;
  /**
   * Whether it gives the kind the field takes (#220): true comes first and says so, false says what
   * it is and what is needed. Undefined where that does not apply: the field takes anything, the
   * type is not known, or it is an object to read a field of.
   */
  fits?: boolean;
  insertText: string;
  /** The range the text replaces, as offsets. */
  range: SourceRange;
  sortText: string;
}

/** What an editor knows about the field it is in: the names in reach and what they held on the last run. */
export interface CelSource {
  scope: FlowScope;
  samples?: SampleData | undefined;
  /** A name the field is for (an input's): a field of that name is offered first. */
  prefer?: string | undefined;
  /** The kind of value the field takes: a field of the preferred name of another known kind is not preferred. */
  preferKind?: ScopeKind | undefined;
}

const CHAIN =
  /[A-Za-z_][A-Za-z0-9_]*(?:\.\??[A-Za-z_][A-Za-z0-9_]*|\[\??(?:'[^']*'|"[^"]*"|[0-9]+)\])*$/;

/** The path the cursor is reading: what stands before `end` as a plain chain, or "". */
function chainBefore(text: string, end: number): string {
  return text.slice(0, end).match(CHAIN)?.[0] ?? "";
}

const BUCKET: Record<CelItemKind, string> = {
  // A field's allowed values come first where they are offered: they are what is meant there.
  value: "0",
  start: "0",
  field: "1",
  step: "2",
  keyword: "8",
  function: "9",
};

/** Whether a field is the one the editor's field is named for, and a value it can take. */
const preferred = (one: Completion, source: CelSource) =>
  one.kind === "field" &&
  source.prefer === one.label &&
  (!source.preferKind ||
    source.preferKind === "any" ||
    !one.type ||
    one.type.kind === "any" ||
    one.type.kind === source.preferKind);

/** Whether a name gives the kind the field takes: what `CelItem.fits` says. */
function fitOf(one: Completion, source: CelSource): boolean | undefined {
  const wanted = source.preferKind;
  if (!sortsByKind(wanted)) return undefined;
  if (one.kind !== "field" && one.kind !== "step" && one.kind !== "start") return undefined;
  const type = one.type;
  if (!type || type.kind === "any") return undefined;
  // An object is where a value is read from, unless an object is what is wanted.
  if (type.kind === "object" && wanted !== "object") return undefined;
  return type.kind === wanted;
}

/** What can be written at `offset`, each with its type and, where one is known, a sample. */
export function celItems(text: string, offset: number, source: CelSource): CelItem[] {
  const found = completionsAt(text, offset, source.scope);
  return found.map((one, at) => {
    const dotted = text[one.replace.start] === ".";
    const receiver = dotted ? chainBefore(text, one.replace.start) : "";
    const plain = one.kind === "function" || one.kind === "keyword" || one.kind === "value";
    const path = plain ? "" : receiver ? `${receiver}.${one.label}` : one.label;
    const sample = one.sample ?? (path ? valueAtPath(path, source.samples) : undefined);
    const type =
      one.kind === "function"
        ? (one.signature ?? "")
        : one.kind === "value"
          ? `a value of ${one.source ?? "the field"}`
          : describeType(one.type);
    const fits = fitOf(one, source);
    const lines = [one.description];
    if (fits === false) lines.unshift(`This field needs ${kindWords(source.preferKind).one}.`);
    if (sample !== undefined) lines.push(`sample: ${sampleText(sample, 200)}`);
    else if (path) lines.push("types only, no sample yet");
    const said = one.optional ? `${type}, optional` : type;
    return {
      label: one.label,
      kind: one.kind,
      // Every name is still offered: it may be part of a larger expression.
      detail:
        fits === true
          ? `${said} · fits here`
          : fits === false
            ? `is ${shortType(one.type)}, this needs ${kindWords(source.preferKind).one}`
            : said,
      ...(fits !== undefined ? { fits } : {}),
      documentation: lines.filter(Boolean).join("\n\n"),
      ...(sample !== undefined ? { sample: sampleText(sample, 28) } : {}),
      insertText: one.insert,
      range: one.replace,
      // Values keep the order their schema lists them in; names are in the order of the alphabet.
      // What fits the field's kind comes after its allowed values and before everything else.
      sortText: `${preferred(one, source) ? "!" : fits ? "0z" : BUCKET[one.kind]}${one.kind === "value" ? String(at).padStart(4, "0") : one.label}`,
    };
  });
}

/** What hovering at `offset` says, or undefined when there is nothing to say. Markdown. */
export function celHover(
  text: string,
  offset: number,
  source: CelSource,
): { range: SourceRange; markdown: string } | undefined {
  const behind = (/[A-Za-z0-9_]*$/.exec(text.slice(0, offset))?.[0] ?? "").length;
  const ahead = (/^[A-Za-z0-9_]*/.exec(text.slice(offset))?.[0] ?? "").length;
  const start = offset - behind;
  const end = offset + ahead;
  const word = text.slice(start, end);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(word)) return undefined;
  const range = { start, end };
  const dot =
    text[start - 1] === "." ? start - 1 : text.slice(start - 2, start) === ".?" ? start - 2 : -1;
  const head = dot >= 0 ? chainBefore(text, dot) : "";
  // A function: written with parentheses, or after a value that is not in the scope.
  const words = EXPRESSION_FUNCTIONS.find((one) => one.name === word);
  if (words && (text[end] === "(" || (dot >= 0 && !head))) {
    return {
      range,
      markdown: `\`${words.signature}\`\n\n${words.description}\n\nExample: \`${words.example}\``,
    };
  }
  const path = head ? `${head}.${word}` : word;
  const type = checkExpression(path, source.scope).type;
  if (!type) return undefined;
  const lines = [`**${word}**: ${describeType(type)}`];
  const sample = valueAtPath(path, source.samples);
  if (sample !== undefined) lines.push(`sample: \`${sampleText(sample, 200)}\``);
  return { range, markdown: lines.join("\n\n") };
}

export interface CelMarker {
  range: SourceRange;
  severity: "error" | "warning";
  message: string;
}

/** The wavy underlines of an expression, as offsets. Untyped values never have one. */
export function celMarkers(text: string, source: CelSource, check: CheckOptions = {}): CelMarker[] {
  const { diagnostics } = checkExpression(text, source.scope, check);
  return diagnostics.map((one) => ({
    range:
      one.range.end > one.range.start
        ? one.range
        : { start: one.range.start, end: Math.min(text.length, one.range.start + 1) },
    severity: one.severity,
    message: one.message,
  }));
}
