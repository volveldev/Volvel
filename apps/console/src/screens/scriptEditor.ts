import { lineDiff } from "../kit/diff.ts";

/** The parts of a body that a script's code fills in itself: read from it, never set by hand. */
const READ_FROM_CODE = new Set(["input", "output", "schemaSource"]);

/** A value written out the same way whatever the order of its keys, to compare two of them. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

/** The places where two texts differ, counted as a reader sees them: each run of changed lines is one. */
export function changedPlaces(before: string, after: string): number {
  if (before === after) return 0;
  let places = 0;
  let inside = false;
  for (const line of lineDiff(before.split("\n"), after.split("\n"))) {
    if (line.type === "same") inside = false;
    else if (!inside) {
      inside = true;
      places += 1;
    }
  }
  return places;
}

/**
 * What a draft changes in what is deployed: the places in the code, and the settings. A draft of
 * something never deployed has nothing to be compared with, and is `undefined`.
 */
export function draftChanges(
  deployed: { source?: { code: string }; [key: string]: unknown } | undefined,
  draft: { source?: { code: string }; schemaSource?: string; [key: string]: unknown },
): { code: number; settings: number } | undefined {
  if (!deployed) return undefined;
  const code = changedPlaces(deployed.source?.code ?? "", draft.source?.code ?? "");
  const fromCode = draft.schemaSource === "code" || deployed.schemaSource === "code";
  const keys = new Set([...Object.keys(deployed), ...Object.keys(draft)]);
  let settings = 0;
  for (const key of keys) {
    if (key === "source" || (fromCode && READ_FROM_CODE.has(key))) continue;
    if (stable(deployed[key]) !== stable(draft[key])) settings += 1;
  }
  return { code, settings };
}

/** "Draft · 3 changes", and the words that say where they are, for the header. */
export function draftWords(changes: { code: number; settings: number } | undefined): {
  label: string;
  detail: string | undefined;
} {
  if (!changes) return { label: "Draft, never deployed", detail: undefined };
  const total = changes.code + changes.settings;
  if (total === 0)
    return { label: "Draft · no changes", detail: "The draft is the same as what is deployed." };
  const parts = [
    changes.code > 0 ? `${changes.code} in the code` : undefined,
    changes.settings > 0
      ? `${changes.settings} ${changes.settings === 1 ? "setting" : "settings"}`
      : undefined,
  ].filter(Boolean);
  return {
    label: `Draft · ${total} ${total === 1 ? "change" : "changes"}`,
    detail: `Changed from what is deployed: ${parts.join(" and ")}.`,
  };
}

/** One input kept to test a script with, in this browser. */
export interface KeptInput {
  name: string;
  input: unknown;
  savedAt: string;
}

/** The most inputs kept for one script. The oldest goes first. */
export const MOST_KEPT_INPUTS = 10;

const keptKey = (root: string, path: string) => `vx-test-inputs:${root}:${path}`;

/** The inputs kept to test one script, newest first. */
export function keptInputs(root: string, path: string): KeptInput[] {
  try {
    const kept = JSON.parse(localStorage.getItem(keptKey(root, path)) ?? "[]");
    return Array.isArray(kept)
      ? kept.filter(
          (one): one is KeptInput =>
            typeof one === "object" && one !== null && typeof one.name === "string",
        )
      : [];
  } catch {
    return [];
  }
}

/**
 * Keeps an input under a name, newest first. One with the same name is replaced. Resolves to the
 * list as it is now, or throws when this browser keeps nothing.
 */
export function keepInput(root: string, path: string, name: string, input: unknown): KeptInput[] {
  const next = [
    { name, input, savedAt: new Date().toISOString() },
    ...keptInputs(root, path).filter((one) => one.name !== name),
  ].slice(0, MOST_KEPT_INPUTS);
  localStorage.setItem(keptKey(root, path), JSON.stringify(next));
  return next;
}

/** Forgets one kept input, by its name. */
export function dropInput(root: string, path: string, name: string): KeptInput[] {
  const next = keptInputs(root, path).filter((one) => one.name !== name);
  if (next.length === 0) localStorage.removeItem(keptKey(root, path));
  else localStorage.setItem(keptKey(root, path), JSON.stringify(next));
  return next;
}

/** A name for an input, from what it holds: `reset_state: true`. */
export function inputName(input: unknown): string {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const entries = Object.entries(input as Record<string, unknown>);
    if (entries.length === 0) return "Empty input";
    const said = entries.map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join(", ");
    return said.length > 48 ? `${said.slice(0, 47)}…` : said;
  }
  const said = JSON.stringify(input) ?? "Empty input";
  return said.length > 48 ? `${said.slice(0, 47)}…` : said;
}

/** One thing the input takes, as the Settings tab says it: `reset_state` true/false, optional. */
export interface InputPart {
  name: string;
  /** What it is: "true/false", "text", "a number", "a list", "one of a, b". */
  is: string;
  optional: boolean;
}

/** What a JSON Schema value is, in words. */
function valueWords(schema: Record<string, unknown>): string {
  if (Array.isArray(schema.enum)) {
    const shown = schema.enum.slice(0, 4).map((value) => JSON.stringify(value));
    return `one of ${shown.join(", ")}${schema.enum.length > 4 ? "…" : ""}`;
  }
  const type = Array.isArray(schema.type) ? schema.type.find((one) => one !== "null") : schema.type;
  if (type === "boolean") return "true/false";
  if (type === "integer") return "a whole number";
  if (type === "number") return "a number";
  if (type === "array") return "a list";
  if (type === "object") return "an object";
  if (type === "string") {
    if (schema.format === "date") return "a date";
    if (schema.format === "date-time") return "a time";
    if (schema.format === "email") return "an email address";
    if (schema.format === "uri") return "a web address";
    return "text";
  }
  return "any value";
}

/**
 * The input a schema takes, field by field, in the order the schema keeps. Nothing when the schema
 * names no fields: it takes any object, or is not an object.
 */
export function inputParts(schema: unknown): InputPart[] {
  if (!schema || typeof schema !== "object") return [];
  const object = schema as Record<string, unknown>;
  const properties = object.properties;
  if (!properties || typeof properties !== "object") return [];
  const required = new Set(Array.isArray(object.required) ? (object.required as string[]) : []);
  const order = Array.isArray(object["x-order"])
    ? (object["x-order"] as string[]).filter((name) => name in properties)
    : [];
  const names = [...new Set([...order, ...Object.keys(properties)])];
  return names.map((name) => ({
    name,
    is: valueWords(
      ((properties as Record<string, unknown>)[name] ?? {}) as Record<string, unknown>,
    ),
    optional: !required.has(name),
  }));
}

/** "0:30", "1:03:30": a number of seconds as a clock reads it. */
export function clock(seconds: number): string {
  const whole = Math.round(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/**
 * When the tries start, after the first one fails: each waits `delay` seconds, or twice as long as
 * the one before when the wait grows. Nothing when there are none.
 */
export function retryWords(limit: number, delay: number, backoff: boolean): string | undefined {
  if (limit <= 0) return undefined;
  const at: number[] = [];
  let total = 0;
  for (let n = 0; n < limit; n++) {
    total += backoff ? delay * 2 ** n : delay;
    at.push(total);
  }
  const said = (at.length > 4 ? at.slice(0, 3) : at).map(clock);
  const list =
    said.length === 1 ? said[0] : `${said.slice(0, -1).join(", ")} and ${said[said.length - 1]}`;
  if (at.length <= 4) return `It tries again about ${list} after the first try fails.`;
  return `It tries again about ${said.join(", ")} and ${at.length - 3} more times after the first try fails. The last try is about ${clock(at[at.length - 1] as number)} after it.`;
}

/** What a script reaches, by the list of its `uses` it is in. */
export type ReachKind =
  | "tables"
  | "connections"
  | "connectionGroups"
  | "sources"
  | "secrets"
  | "variables"
  | "events";

/** One thing the code uses, found by reading it. */
export interface FoundUse {
  kind: ReachKind;
  name: string;
  /** "reads and writes" or "reads" for a table; the word for the others. */
  access: string;
}

const WRITES = /\.(insert|insertMany|update|delete)\s*\(/;

/**
 * What the code reaches through its context, read from the text: `ctx.table("visits")`,
 * `ctx.connection("sms")`, `ctx.secret("KEY")` and the like, with a name written out in quotes.
 * A name built at run time is not found. A table is written to when its client, held in a constant
 * or called at once, is given an insert, update or delete.
 */
export function foundInCode(code: string): FoundUse[] {
  const found = new Map<string, FoundUse>();
  const add = (use: FoundUse) => {
    const key = `${use.kind}:${use.name}`;
    const had = found.get(key);
    if (!had || (had.access === "reads" && use.access === "reads and writes")) found.set(key, use);
  };
  const quoted = String.raw`\(\s*(["'\`])([^"'\`$]+)\1\s*[,)]`;
  const calls: [RegExp, ReachKind, string][] = [
    [new RegExp(String.raw`\.connection${quoted}`, "g"), "connections", "calls"],
    [new RegExp(String.raw`\.connections${quoted}`, "g"), "connectionGroups", "calls"],
    [new RegExp(String.raw`\.secret${quoted}`, "g"), "secrets", "reads"],
    [new RegExp(String.raw`\.variable${quoted}`, "g"), "variables", "reads"],
    [new RegExp(String.raw`\.source${quoted}`, "g"), "sources", "reads"],
    [new RegExp(String.raw`\.events\s*\.publish${quoted}`, "g"), "events", "publishes"],
  ];
  for (const [pattern, kind, access] of calls) {
    for (const match of code.matchAll(pattern)) add({ kind, name: match[2] as string, access });
  }
  // On the context, not on what a call gave: `ctx.source("lab").table("results")` is the source's.
  const table = new RegExp(String.raw`(?<=[\w$])\.table${quoted}`, "g");
  for (const match of code.matchAll(table)) {
    const name = match[2] as string;
    const at = match.index ?? 0;
    const after = code.slice(at + match[0].length - 1, at + match[0].length + 80);
    // Called at once: ctx.table("x").insert(…).
    let writes = WRITES.test(after.split("\n")[0] ?? "");
    // Held: const visits = ctx.table("x"); … visits.update(…).
    const line = code.slice(code.lastIndexOf("\n", at) + 1, at);
    const held = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?[\w$.]*$/.exec(line);
    if (!writes && held?.[1]) {
      writes = new RegExp(
        `\\b${held[1].replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}\\s*${WRITES.source}`,
      ).test(code);
    }
    add({ kind: "tables", name, access: writes ? "reads and writes" : "reads" });
  }
  return [...found.values()];
}
