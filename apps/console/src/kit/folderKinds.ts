/**
 * The kinds of resource as the folder page groups and counts them (#766, decision 0031 §10). A
 * folder's items are grouped by kind, and the groups come in the order of the navigation: Build,
 * then Operate, then Data, then Configure (`nav.ts`). A kind the navigation does not list comes
 * last, by name. One place for the order and the words, so the page, its sub-folders' counts and
 * the review of a folder's deletion say them alike (POLISH-002).
 */
import { kindName } from "./objects.tsx";

/** Each kind, in the order of the navigation, with its words: one, many. */
const KINDS: readonly (readonly [kind: string, one: string, many: string])[] = [
  // Build
  ["flow", "flow", "flows"],
  ["script", "script", "scripts"],
  ["model", "model", "models"],
  ["interface", "App Builder app", "App Builder apps"],
  ["app", "app", "apps"],
  ["connector", "connector", "connectors"],
  ["trigger_source", "trigger source", "trigger sources"],
  ["doc", "page", "pages"],
  // Operate
  ["event", "event", "events"],
  ["trigger", "trigger", "triggers"],
  ["schedule", "schedule", "schedules"],
  // Data
  ["table", "table", "tables"],
  ["query", "query", "queries"],
  ["data_source", "data source", "data sources"],
  ["dashboard", "dashboard", "dashboards"],
  // Configure
  ["connection", "connection", "connections"],
  ["connection_group", "connection group", "connection groups"],
  ["variable", "variable", "variables"],
];

const PLACE = new Map(KINDS.map(([kind], index) => [kind, index]));
const WORDS = new Map(KINDS.map(([kind, one, many]) => [kind, [one, many] as const]));

/** A kind's words, one and many: "script", "scripts". */
export function kindNouns(kind: string): readonly [string, string] {
  const known = WORDS.get(kind);
  if (known) return known;
  const one = kindName(kind).toLowerCase();
  return [one, one.endsWith("y") ? `${one.slice(0, -1)}ies` : `${one}s`];
}

/** The kind a list's noun names: `script` for "script". Nothing for a noun of several kinds. */
export function kindOfNoun(noun: string): string | undefined {
  return KINDS.find(([, one]) => one === noun)?.[0];
}

/** "1 script", "6 scripts". */
export const kindCount = (kind: string, count: number) => {
  const [one, many] = kindNouns(kind);
  return `${count} ${count === 1 ? one : many}`;
};

/** A kind's group heading on the folder page: "Scripts". */
export const kindGroupTitle = (kind: string) => {
  const many = kindNouns(kind)[1];
  return `${many[0]?.toUpperCase() ?? ""}${many.slice(1)}`;
};

/** Sorts kinds in the order of the navigation, then the rest by name. */
export function byKindOrder(a: string, b: string): number {
  const at = PLACE.get(a) ?? Number.MAX_SAFE_INTEGER;
  const bt = PLACE.get(b) ?? Number.MAX_SAFE_INTEGER;
  return at - bt || (a < b ? -1 : a > b ? 1 : 0);
}

/** "2 flows, 6 scripts, 1 event", in the order of the navigation. Nothing for no kinds. */
export function kindCounts(counts: Readonly<Record<string, number>>): string {
  return Object.entries(counts)
    .filter(([, count]) => count > 0)
    .sort(([a], [b]) => byKindOrder(a, b))
    .map(([kind, count]) => kindCount(kind, count))
    .join(", ");
}
