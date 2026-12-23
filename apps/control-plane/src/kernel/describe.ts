/**
 * What a change to a resource does, in a few plain sentences: "Adds the step
 * approve (an approval: Approve a large order)". For people deciding whether to
 * deploy or promote. It reads the two bodies and never anything else, so it is
 * the same wherever it is asked.
 */

import type { ModelBody } from "@volvel/manifest";
import { modelFieldsChanged } from "./data/model-review.js";

type Body = Record<string, unknown> | null | undefined;

const MAX_SENTENCES = 8;

const list = (names: string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

// The database keeps a body's keys in an order of its own, so two bodies are the same when
// their keys and values are, in whatever order they are written.
const ordered = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(ordered)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value as Record<string, unknown>)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([key, one]) => [key, ordered(one)]),
        )
      : value;
const same = (a: unknown, b: unknown) =>
  JSON.stringify(ordered(a ?? null)) === JSON.stringify(ordered(b ?? null));

const STEP: Record<string, string> = {
  trigger: "a trigger",
  script: "a script step",
  branch: "a branch",
  set: "a step that sets values",
  foreach: "a step for each item",
  join: "a join",
  delay: "a wait",
  approval: "an approval",
  subflow: "a step that runs a flow",
  respond: "a reply to the request",
  fail: "a step that fails the run",
};

function describeStep(node: Record<string, unknown>): string {
  const kind = STEP[String(node.type)] ?? String(node.type);
  const detail =
    node.type === "approval"
      ? String(node.title ?? "")
      : node.type === "script"
        ? String(node.script ?? "")
        : node.type === "trigger"
          ? String((node.trigger as { type?: string } | undefined)?.type ?? "")
          : node.type === "delay"
            ? `${node.seconds}s`
            : "";
  return detail ? `${kind}: ${detail}` : kind;
}

function describeFlow(before: Body, after: Body): string[] {
  // A draft may hold a step that is not an object: it is described as a step of no kind.
  const stepsOf = (body: Body) =>
    Object.fromEntries(
      Object.entries((body?.nodes ?? {}) as object).map(([id, step]) => [id, step ?? {}]),
    ) as Record<string, Record<string, unknown>>;
  const was = stepsOf(before);
  const now = stepsOf(after);
  const out: string[] = [];
  for (const id of Object.keys(now).filter((id) => !(id in was)))
    out.push(`Adds the step ${id} (${describeStep(now[id] as Record<string, unknown>)}).`);
  for (const id of Object.keys(was).filter((id) => !(id in now)))
    out.push(`Removes the step ${id}.`);
  for (const id of Object.keys(now).filter((id) => id in was)) {
    const a = was[id] as Record<string, unknown>;
    const b = now[id] as Record<string, unknown>;
    if (a.type !== b.type) out.push(`Makes ${id} ${describeStep(b)}.`);
    else if (!same(a, b)) {
      const fields = Object.keys({ ...a, ...b }).filter(
        (key) => key !== "type" && !same(a[key], b[key]),
      );
      out.push(`Changes ${list(fields)} of the step ${id}.`);
    }
  }
  const edges = (body: Body) =>
    new Set(
      ((body?.edges ?? []) as { from: string; to: string; error?: boolean }[]).map(
        (edge) => `${edge.from} → ${edge.to}${edge.error ? " on error" : ""}`,
      ),
    );
  const [ea, eb] = [edges(before), edges(after)];
  const added = [...eb].filter((edge) => !ea.has(edge));
  const removed = [...ea].filter((edge) => !eb.has(edge));
  if (added.length) out.push(`Connects ${list(added)}.`);
  if (removed.length) out.push(`Disconnects ${list(removed)}.`);
  if (!same(before?.description, after?.description)) out.push("Changes what it says it does.");
  return out;
}

function describeScript(before: Body, after: Body): string[] {
  const out: string[] = [];
  const code = (body: Body) => (body?.source as { code?: string } | undefined)?.code;
  if (!same(code(before), code(after))) {
    const lines = (text: string | undefined) => (text ?? "").split("\n").length;
    const delta = lines(code(after)) - lines(code(before));
    const line = (n: number) => (n === 1 ? "line" : "lines");
    out.push(
      `Changes its code${delta === 0 ? "" : delta > 0 ? ` (${delta} more ${line(delta)})` : ` (${-delta} fewer ${line(-delta)})`}.`,
    );
  }
  const uses = (body: Body, kind: string) =>
    ((body?.uses as Record<string, string[]> | undefined)?.[kind] ?? []) as string[];
  for (const [kind, noun] of [
    ["connections", "connection"],
    ["secrets", "secret"],
    ["variables", "variable"],
    ["tables", "table"],
  ] as const) {
    const a = uses(before, kind);
    const b = uses(after, kind);
    const gained = b.filter((name) => !a.includes(name));
    const lost = a.filter((name) => !b.includes(name));
    if (gained.length)
      out.push(`Now uses the ${noun}${gained.length > 1 ? "s" : ""} ${list(gained)}.`);
    if (lost.length)
      out.push(`No longer uses the ${noun}${lost.length > 1 ? "s" : ""} ${list(lost)}.`);
  }
  if (!same(before?.timeoutSeconds, after?.timeoutSeconds))
    out.push(`Gives up after ${after?.timeoutSeconds}s instead of ${before?.timeoutSeconds}s.`);
  const retries = (body: Body) => (body?.retries as { limit?: number } | undefined)?.limit ?? 0;
  if (retries(before) !== retries(after))
    out.push(`Tries again ${retries(after)} times instead of ${retries(before)}.`);
  if (!same(before?.input, after?.input)) out.push("Changes the input it takes.");
  if (!same(before?.description, after?.description)) out.push("Changes what it says it does.");
  return out;
}

function describeTable(before: Body, after: Body): string[] {
  const was = (before?.columns ?? {}) as Record<string, Record<string, unknown>>;
  const now = (after?.columns ?? {}) as Record<string, Record<string, unknown>>;
  const out: string[] = [];
  // A column that names the one it was is that column renamed, with its values: not one added
  // and one retired.
  const renamed = Object.keys(now).filter((name) => {
    const from = now[name]?.renamedFrom;
    return !(name in was) && typeof from === "string" && from in was && !(from in now);
  });
  const from = new Set(renamed.map((name) => now[name]?.renamedFrom as string));
  const added = Object.keys(now).filter((name) => !(name in was) && !renamed.includes(name));
  const removed = Object.keys(was).filter((name) => !(name in now) && !from.has(name));
  const changed = Object.keys(now).filter((name) => {
    if (!(name in was)) return false;
    const { renamedFrom: _a, ...a } = was[name] as Record<string, unknown>;
    const { renamedFrom: _b, ...b } = now[name] as Record<string, unknown>;
    return !same(a, b);
  });
  if (added.length) out.push(`Adds the column${added.length > 1 ? "s" : ""} ${list(added)}.`);
  for (const name of renamed)
    out.push(`Renames the column ${now[name]?.renamedFrom} to ${name}; its values are kept.`);
  if (removed.length)
    out.push(
      `Retires the column${removed.length > 1 ? "s" : ""} ${list(removed)}; ${removed.length > 1 ? "their" : "its"} data is kept.`,
    );
  if (changed.length)
    out.push(`Changes the column${changed.length > 1 ? "s" : ""} ${list(changed)}.`);
  if (!same(before?.description, after?.description)) out.push("Changes what it says it holds.");
  if (!same(before?.display, after?.display))
    out.push(
      typeof after?.display === "string"
        ? `Shows ${after.display} where another table points to a row.`
        : "Shows a row's ID where another table points to it.",
    );
  if (!same(before?.indexes, after?.indexes)) out.push("Changes its indexes.");
  if (!same(before?.policy, after?.policy)) out.push("Changes who sees which rows.");
  return out;
}

function describeInterface(before: Body, after: Body): string[] {
  const pages = (body: Body) =>
    (body?.pages ?? []) as { id: string; title?: string; widgets?: { id: string }[] }[];
  const [a, b] = [pages(before), pages(after)];
  const out: string[] = [];
  const added = b.filter((page) => !a.some((one) => one.id === page.id));
  const removed = a.filter((page) => !b.some((one) => one.id === page.id));
  if (added.length)
    out.push(
      `Adds the page${added.length > 1 ? "s" : ""} ${list(added.map((page) => page.title ?? page.id))}.`,
    );
  if (removed.length)
    out.push(
      `Removes the page${removed.length > 1 ? "s" : ""} ${list(removed.map((page) => page.title ?? page.id))}.`,
    );
  for (const page of b) {
    const old = a.find((one) => one.id === page.id);
    if (!old || same(old, page)) continue;
    const count = (page.widgets ?? []).length - (old.widgets ?? []).length;
    out.push(
      `Changes the page ${page.title ?? page.id}${count > 0 ? ` (${count} more widgets)` : count < 0 ? ` (${-count} fewer widgets)` : ""}.`,
    );
  }
  return out;
}

type Widget = { id: string; title?: string };

/** What changed among a page's widgets, by the words the page uses for them. */
function describeWidgets(was: Widget[], now: Widget[]): string[] {
  const name = (widget: Widget) => widget.title ?? widget.id;
  const out: string[] = [];
  const added = now.filter((widget) => !was.some((one) => one.id === widget.id));
  const removed = was.filter((widget) => !now.some((one) => one.id === widget.id));
  const changed = now.filter((widget) => {
    const old = was.find((one) => one.id === widget.id);
    return old !== undefined && !same(old, widget);
  });
  if (added.length) out.push(`Adds ${list(added.map(name))}.`);
  if (removed.length) out.push(`Removes ${list(removed.map(name))}.`);
  if (changed.length) out.push(`Changes ${list(changed.map(name))}.`);
  return out;
}

function describeDashboard(before: Body, after: Body): string[] {
  const out = describeWidgets(
    (before?.widgets ?? []) as Widget[],
    (after?.widgets ?? []) as Widget[],
  );
  if (!same(before?.title, after?.title)) out.push("Changes its title.");
  return out;
}

/** A model's change, in the deploy review's words (#407): "Changes its SQL and write mode." */
function describeModel(before: Body, after: Body): string[] {
  const changed = modelFieldsChanged(before as unknown as ModelBody, after as unknown as ModelBody);
  return changed.length > 0 ? [`Changes its ${list(changed)}.`] : [];
}

function describeGeneric(before: Body, after: Body): string[] {
  const fields = Object.keys({ ...(before ?? {}), ...(after ?? {}) }).filter(
    (key) => !same(before?.[key], after?.[key]),
  );
  return fields.length ? [`Changes ${list(fields)}.`] : [];
}

/**
 * Sentences for one change. `before` is what runs now, or nothing for a new
 * resource; `after` is the draft, or nothing for a removal.
 */
export function describeChange(kind: string, before: Body, after: Body): string[] {
  // A kind is said as people say it: "trigger source", not "trigger_source".
  const noun = kind.replaceAll("_", " ");
  if (!before && after) {
    if (kind === "flow") {
      const steps = Object.keys((after.nodes ?? {}) as object).length;
      return [`A new flow of ${steps} step${steps === 1 ? "" : "s"}.`];
    }
    if (kind === "table") {
      const columns = Object.keys((after.columns ?? {}) as object);
      return [`A new table with the columns ${list(columns)}.`];
    }
    return [`A new ${noun}.`];
  }
  if (before && !after) {
    return kind === "table"
      ? ["Retires the table. Its rows are kept until someone deletes them for good."]
      : [`Removes the ${noun}.`];
  }
  const said =
    kind === "flow"
      ? describeFlow(before, after)
      : kind === "script" || kind === "connector" || kind === "trigger_source"
        ? describeScript(before, after)
        : kind === "table"
          ? describeTable(before, after)
          : kind === "interface"
            ? describeInterface(before, after)
            : kind === "dashboard"
              ? describeDashboard(before, after)
              : kind === "model"
                ? describeModel(before, after)
                : describeGeneric(before, after);
  if (said.length === 0) return ["No change that matters to how it runs."];
  return said.length > MAX_SENTENCES
    ? [...said.slice(0, MAX_SENTENCES - 1), `And ${said.length - MAX_SENTENCES + 1} more changes.`]
    : said;
}
