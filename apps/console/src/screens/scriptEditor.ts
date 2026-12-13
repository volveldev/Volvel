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
