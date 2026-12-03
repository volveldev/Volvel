/**
 * A change to part of a resource's body (#373), for the draft tools: the model names what it
 * changes instead of sending the whole body again. It is the same for every kind, so a tool that
 * drafts any resource by its path (#376) takes it as it is.
 *
 * - `{ set: "nodes.approve.title", to: "…" }` gives a key its value, or replaces an item of a list;
 * - `{ remove: "nodes.notify" }` removes a key or an item; `{ remove: "edges", where: { to: "notify" } }`
 *   removes every item of a list that has those fields;
 * - `{ add: "edges", value: { … } }` adds an item at the end of a list, or a key that is not there.
 *
 * A path names keys by dots. In a list, a name is the item with that `id`, or else its index from
 * 0. A key with a dot in its name is changed through its parent. The changes are applied in order
 * to a copy of the body; a change that does not fit what is there refuses them all, in words that
 * name the change and what is there instead. The body that comes out is checked as a whole body is.
 */
import { badRequest } from "../errors.js";

export interface Change {
  set?: string;
  to?: unknown;
  remove?: string;
  where?: Record<string, unknown>;
  add?: string;
  value?: unknown;
}

/** The tools' schema for `changes`, lean: what a change is, said once in each tool's description. */
export const CHANGES_SCHEMA = {
  type: "array",
  description:
    'In place of body, changes in order: {"set":"nodes.a.title","to":…}, {"remove":"nodes.b"}, {"remove":"edges","where":{"to":"b"}}, {"add":"edges","value":…}. Dotted paths; a list item by id or index.',
  items: {
    type: "object",
    properties: {
      set: { type: "string" },
      to: {},
      remove: { type: "string" },
      where: { type: "object" },
      add: { type: "string" },
      value: {},
    },
    additionalProperties: false,
  },
} as const;

/** How many names a refusal lists of what is there, at most. */
const NAMES_SAID = 20;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const quoted = (names: string[]) => {
  const said = names.slice(0, NAMES_SAID).map((name) => `\`${name}\``);
  const more = names.length > NAMES_SAID ? ` and ${names.length - NAMES_SAID} more` : "";
  return said.length <= 1 && !more
    ? (said[0] ?? "")
    : more
      ? `${said.join(", ")}${more}`
      : `${said.slice(0, -1).join(", ")} and ${said.at(-1)}`;
};

/** What a value is, in a word, for a refusal. */
const kindOf = (value: unknown) =>
  Array.isArray(value)
    ? "a list"
    : value === null
      ? "null"
      : typeof value === "object"
        ? "an object"
        : `a ${typeof value}`;

/** Whether two values are the same, whatever order their keys are in. */
function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((one, index) => same(one, b[index]));
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => same(a[key], b[key]));
  }
  return a === b;
}

/** Whether an item has every field `where` gives, each the same value. */
const matches = (item: unknown, where: Record<string, unknown>) =>
  isRecord(item) && Object.entries(where).every(([key, value]) => same(item[key], value));

/** Where a name is in a list: the item with that `id`, or else that index; or none. */
function indexIn(list: unknown[], name: string): number | undefined {
  const byId = list.findIndex((item) => isRecord(item) && item.id === name);
  if (byId >= 0) return byId;
  if (/^(0|[1-9]\d*)$/.test(name) && Number(name) < list.length) return Number(name);
  return undefined;
}

/** What a container has, said for a refusal: its keys, or its ids or indexes. */
function hasWords(container: unknown, at: string): string {
  if (Array.isArray(container)) {
    const ids = container.flatMap((item) =>
      isRecord(item) && typeof item.id === "string" ? [item.id] : [],
    );
    if (ids.length === container.length && ids.length > 0) return ` It has ${quoted(ids)}.`;
    return container.length === 0
      ? ` \`${at}\` is an empty list.`
      : ` Give an index from 0 to ${container.length - 1}, or an item's \`id\`.`;
  }
  const keys = isRecord(container) ? Object.keys(container) : [];
  return keys.length > 0 ? ` It has ${quoted(keys)}.` : "";
}

/** Applies the changes to a copy of the body, in order, or refuses them all in words. */
export function applyChanges(
  body: Record<string, unknown>,
  changes: readonly Change[],
): Record<string, unknown> {
  const out = structuredClone(body);
  changes.forEach((change, index) => {
    const named = (["set", "remove", "add"] as const).filter((op) => change[op] !== undefined);
    const refuse = (detail: string) =>
      badRequest(
        `Change ${index + 1}${named.length === 1 ? ` (${named[0]} \`${change[named[0] as "set"]}\`)` : ""}: ${detail} Nothing was changed.`,
      );
    if (named.length !== 1) throw refuse("A change is one of `set`, `remove` or `add`.");
    const op = named[0] as "set" | "remove" | "add";
    const path = change[op] as string;
    if (op === "set" && !("to" in change)) throw refuse("It gives no `to`.");
    if (op === "add" && !("value" in change)) throw refuse("It gives no `value`.");
    if (op !== "set" && "to" in change) throw refuse("`to` goes with `set`.");
    if (op !== "add" && "value" in change) throw refuse("`value` goes with `add`.");
    if (op !== "remove" && change.where !== undefined) throw refuse("`where` goes with `remove`.");

    const names = path.split(".");
    if (names.some((name) => name === "" || name === "__proto__")) {
      throw refuse("A path is names joined by dots, such as `nodes.approve.title`.");
    }
    // Down to the container of the last name: every name on the way must be there.
    let container: unknown = out;
    for (let at = 0; at < names.length - 1; at += 1) {
      const name = names[at] as string;
      const where = names.slice(0, at).join(".") || "the body";
      const label = at === 0 ? "The body" : `\`${where}\``;
      if (Array.isArray(container)) {
        const found = indexIn(container, name);
        if (found === undefined)
          throw refuse(`${label} has no item \`${name}\`.${hasWords(container, where)}`);
        container = container[found];
      } else if (isRecord(container)) {
        if (!Object.hasOwn(container, name))
          throw refuse(`${label} has no \`${name}\`.${hasWords(container, where)}`);
        container = container[name];
      } else {
        throw refuse(`${label} is ${kindOf(container)}, which has no \`${name}\`.`);
      }
    }
    const last = names.at(-1) as string;
    const parentPath = names.slice(0, -1).join(".");
    const parentLabel = parentPath ? `\`${parentPath}\`` : "The body";

    if (op === "remove" && change.where !== undefined) {
      const list = Array.isArray(container)
        ? container[indexIn(container, last) ?? -1]
        : isRecord(container)
          ? container[last]
          : undefined;
      if (!Array.isArray(list)) {
        throw refuse(
          `\`where\` removes items of a list, and \`${path}\` is ${list === undefined ? "not there" : kindOf(list)}.`,
        );
      }
      const where = change.where;
      const kept = list.filter((item) => !matches(item, where));
      if (kept.length === list.length)
        throw refuse(`No item of \`${path}\` has ${JSON.stringify(where)}.`);
      list.splice(0, list.length, ...kept);
      return;
    }

    if (Array.isArray(container)) {
      const found = indexIn(container, last);
      if (op === "add") {
        // `add` on a list's item: the item must itself be a list.
        if (found === undefined || !Array.isArray(container[found]))
          throw refuse(`${parentLabel} is a list: \`add\` names a list to add to.`);
        (container[found] as unknown[]).push(change.value);
        return;
      }
      if (found === undefined)
        throw refuse(`${parentLabel} has no item \`${last}\`.${hasWords(container, parentPath)}`);
      if (op === "set") container[found] = change.to;
      else container.splice(found, 1);
      return;
    }
    if (!isRecord(container)) {
      throw refuse(`${parentLabel} is ${kindOf(container)}, which has no \`${last}\`.`);
    }
    const there = Object.hasOwn(container, last);
    if (op === "set") {
      container[last] = change.to;
    } else if (op === "remove") {
      if (!there)
        throw refuse(`${parentLabel} has no \`${last}\`.${hasWords(container, parentPath)}`);
      delete container[last];
    } else if (there && Array.isArray(container[last])) {
      (container[last] as unknown[]).push(change.value);
    } else if (there) {
      throw refuse(`\`${path}\` is already there: \`set\` replaces it.`);
    } else {
      container[last] = change.value;
    }
  });
  return out;
}

/**
 * What a draft tool saves from its input: the whole `body` (through `whole`, which may keep what
 * is there that the body leaves out), or the `changes` applied to what is there. `kind` names the
 * resource in a refusal.
 */
export function bodyFrom(
  input: Record<string, unknown>,
  now: Record<string, unknown> | null,
  kind: string,
  whole: (body: Record<string, unknown>) => Record<string, unknown>,
): Record<string, unknown> {
  const { body, changes } = input;
  if (body !== undefined && changes !== undefined) {
    throw badRequest("Give the whole `body`, or `changes` to what is there: not both.");
  }
  if (changes === undefined) {
    if (!isRecord(body)) throw badRequest(`Give the ${kind}'s whole \`body\`, or its \`changes\`.`);
    return whole(body);
  }
  if (input.create === true) {
    throw badRequest(`A new ${kind} is given as its whole \`body\`, not \`changes\`.`);
  }
  if (!now) {
    throw badRequest(
      `There is no ${kind} at ${String(input.path ?? input.name)} to change: give its whole \`body\`.`,
    );
  }
  return applyChanges(now, changes as Change[]);
}
