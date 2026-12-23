/**
 * The assistant's drafting tool (#266, decision 0010, 4; #376): `draft_resource`, for any kind
 * that has a draft (`DRAFT_KINDS`), by its path. It saves a draft, the same draft the editor would
 * save, through the editors' own save (`saveDraftAs`) and so with every check it makes; and it
 * never deploys.
 *
 * - **Before proposing** (`describe`), it checks what it can without writing: a dev workspace,
 *   the permission for the kind (`interface:write` or `doc:write` alone hold their own kinds),
 *   `code:write` for a script, the standing check, the body as the kind's schema and the
 *   editor's own checks hold it, and `path_taken` for something new. A refusal here is the
 *   model's answer, and no card is drawn. Otherwise it reads the draft there is now (its
 *   revision) and writes the card: the summary, and the diff of the repository file before and
 *   after, from `renderResourceFiles`, and what the draft does outside once deployed (`reaches`):
 *   a schedule that starts runs, a public address, actions that change rows, a public site.
 * - **At Do it** (`call`), it saves with the revision it read when it proposed. Someone who saved
 *   since is answered with the editor's `draft_changed` words, and nothing is saved.
 * - **After saving,** it reports the editor's problems, and what a deploy would refuse, from the
 *   preview's dry run (when the person may read deployments), with a link to the draft in its
 *   editor. It never deploys: the only way to the deploy code is `previewDrafts`, which is always
 *   taken back.
 *
 * A change to a draft that is open in its editor waits for **Apply** there (decision 0010, 3):
 * the diff carries what the proposal read (`base`, `parts`, the bodies before and after), so the
 * editor can check its own state against it and apply it as one step to undo.
 */
import type { JSONValue } from "@volvel/assistant";
import {
  type BundleManifest,
  flowProblems,
  flowToRead,
  folderFilePath,
  folderOfFilePath,
  inWords,
  type ModelBody,
  type ModelTest,
  type ModelWriteMode,
  PATH_PATTERN,
  type ProblemEdge,
  type ProblemNode,
  type ProblemSpec,
  platformKinds,
  renderResourceFiles,
  type TableBody,
} from "@volvel/manifest";
import { checkedDraftBody, devWorkspace, isCodeKind, pathTaken } from "../authoring.js";
import { previewTestsAs, testLabel } from "../data/query/preview-tests.js";
import { mayDraft, mayWriteCode, previewDrafts, saveDraftAs } from "../drafts.js";
import { badRequest, conflict, forbiddenBecause } from "../errors.js";
import { type Known, REDACTED, redactText } from "../execution/redact.js";
import { heldKnown } from "../execution/served.js";
import type { WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import { keyForNew } from "../keys.js";
import { checkWorkspaceModel, type ReaderOfTable, tableReaders } from "../models.js";
import { requireStanding } from "../pages/standing.js";
import { codeSpan, literal } from "../tools/words.js";
import { inRepository, keptInRepository } from "./may.js";
import { bodyFrom, CHANGES_SCHEMA } from "./patch.js";
import { sayAssistantIn } from "./presence.js";
import type { AssistantTool, Caller, Summary, ToolChat, ToolSource } from "./tools.js";

/** The kinds the assistant drafts by path (#376). Not connections, data sources, bindings or roles. */
export const DRAFT_KINDS = [
  "flow",
  "script",
  "table",
  "model",
  "dashboard",
  "app",
  "interface",
  "doc",
  "query",
  "schedule",
  "trigger",
  // A folder's file, `<folder>/folder` (decision 0031, section 11): its title, description, icon
  // and order. Moving a folder is not drafted here (section 12).
  "folder",
] as const;
export type DraftKind = (typeof DRAFT_KINDS)[number];

/**
 * The kinds whose editor takes a proposal by Apply (`useProposalApplier`): a draft of one open in
 * its editor waits for Apply there, and is never saved behind it. An app has no such editor.
 */
export const APPLIED_IN_EDITOR: readonly DraftKind[] = DRAFT_KINDS.filter(
  (kind) => kind !== "app" && kind !== "folder",
);

/** The schema version a kind's draft is saved at: its newest, as its editor saves it. */
export const schemaVersionOf = (kind: string): number =>
  Math.max(1, ...platformKinds.filter((one) => one.kind === kind).map((one) => one.schemaVersion));

/** What nothing deployed means, said on every card of a draft (POLISH-010). */
const NOT_DEPLOYED = "Nothing changes in the running workspace until someone deploys it.";
const NOT_IN_DATABASE = "Nothing changes in the database until it is deployed.";

/**
 * What a card of a draft of code says (decision 0010, 3): once Do it saves it, a worker runs the
 * code to read what it declares, so the code runs before anyone deploys it.
 */
const codeRuns = (kind: "script" | "model") =>
  `When you press Do it, a worker runs this code to read its ${kind === "script" ? "input and output" : "output"}. The code can reach what the worker can reach. Nothing else in the running workspace changes until someone deploys it.`;

/**
 * Whether a draft of `kind` with `body` is code a worker runs once it is saved, to read its input
 * and output (`deriveSchemas`): a script, or a code model. Saving one has the effect `code`.
 */
export const savesCode = (kind: string, body: unknown): kind is "script" | "model" =>
  kind === "script" || (kind === "model" && isCodeKind(kind, body));

/** What the editors start a new script as, as the script editor's `NEW_BODY` does. */
const NEW_SCRIPT = {
  description: "",
  input: { type: "object" },
  output: { type: "object" },
  timeoutSeconds: 60,
  retries: { limit: 0, delaySeconds: 30, backoff: true },
  uses: { connections: [], secrets: [], variables: [] },
};

/**
 * What a draft's card carries besides its words: the diff `DiffView` draws, and what the proposal
 * read, for the save at Do it and for Apply in an open editor.
 */
export interface DraftProposal {
  kind: DraftKind;
  path: string;
  /** The repository file the diff is of, or the source for a script. */
  file: string;
  before: string;
  after: string;
  beforeLabel: string;
  afterLabel: string;
  /** What the proposal read: the draft's revision, or none; and whether the path was free. */
  base: { revision: number | null; create: boolean };
  /** The parts the change touches: a flow's steps (and `edges`), a table's columns, `source`. */
  parts: string[];
  /** The bodies before and after, for an editor that applies the change itself. */
  body: { before: Record<string, unknown> | null; after: Record<string, unknown> };
  /** The draft in its editor, in the console. */
  link: string;
  /** What the draft does outside once deployed, said on the card (#376). */
  reaches?: string[];
  /** For a model (#409): how it writes its derived table, what reads that table, what is wrong. */
  model?: ModelCard;
}

/** What a model's card says besides its diff (#409). */
export interface ModelCard {
  writeMode: ModelWriteMode;
  mergeKey?: string[];
  /** The tables its SQL reads, or a code model's `reads`. */
  inputs: string[];
  /** For an incremental model: the column it reads new rows by, and its lookback (decision 0019). */
  incremental?: { by: string; lookback?: string | number };
  /** For a partitioned model: the partitions its table is cut into, and how much is kept (decision 0021). */
  partition?: { grain: string; keep?: string };
  /**
   * For an extract: the data source's table it copies, read by a worker (decision 0018), and what
   * its editor's check says of the columns it copies (`notes`): a time without a time zone read
   * as UTC unless `zones:` names its zone, a number kept to about 15 digits, a MySQL zero date.
   */
  extract?: { source: string; table: string; notes?: string[] };
  /** For a code model: its rows come from its code, on a worker; what outside it uses (decision 0017). */
  code?: { connections: string[]; sources: string[] };
  /** What reads its derived table, with the workspace's drafts in place: models first. */
  readers: ReaderOfTable[];
  /** What the check every deploy runs finds wrong with it, in the CLI's words. Empty when nothing. */
  problems: string[];
  /**
   * For a SQL model with tests (#669): each test tried on its preview, over the rows the person
   * may see, before it is proposed. Counts and refusals only, never rows. Left out when the person
   * may not preview (`sql:read`) or the SELECT cannot run.
   */
  tests?: { test: string; passed: boolean; broke: number; error?: string }[];
}

/** What is at a path now: its draft, and what is deployed. */
async function standing(kernel: Kernel, workspace: WorkspaceRef, path: string) {
  const [draft, resource] = await Promise.all([
    kernel.db
      .selectFrom("resource_draft")
      .select(["kind", "key", "body", "revision", "deleted", "title"])
      .where("workspace_id", "=", workspace.id)
      .where("path", "=", path)
      .executeTakeFirst(),
    kernel.db
      .selectFrom("resource")
      .select(["kind", "key", "body", "title", "ownership", "meta"])
      .where("workspace_id", "=", workspace.id)
      .where("path", "=", path)
      .executeTakeFirst(),
  ]);
  return { draft, resource };
}

/** How many lines differ between two texts: removed and added, as the diff draws them. */
export function changedLines(before: string, after: string): number {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");
  // Lines that are the same at both ends are left out of the measure.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  if (x.length * y.length > 4_000_000) return x.length + y.length;
  let row = new Array<number>(y.length + 1).fill(0);
  for (const line of x) {
    const next = new Array<number>(y.length + 1).fill(0);
    for (let j = 1; j <= y.length; j += 1) {
      next[j] =
        line === y[j - 1]
          ? (row[j - 1] as number) + 1
          : Math.max(row[j] as number, next[j - 1] as number);
    }
    row = next;
  }
  return x.length + y.length - 2 * (row[y.length] as number);
}

const lines = (count: number) => `${count} line${count === 1 ? "" : "s"}`;

/** "`a`", "`a` and `b`", "`a`, `b` and `c`". */
const named = (names: string[]) => {
  const quoted = names.map((name) => `\`${name}\``);
  return quoted.length <= 1
    ? (quoted[0] ?? "")
    : `${quoted.slice(0, -1).join(", ")} and ${quoted.at(-1)}`;
};

/** A body as its repository file, as `volvel pull` writes it. */
function fileOf(kind: string, path: string, body: Record<string, unknown> | null) {
  if (!body) return { file: "", content: "" };
  const manifest: BundleManifest = {
    kind,
    schemaVersion: schemaVersionOf(kind),
    path,
    ownership: "ui",
    body,
  };
  const files = renderResourceFiles([manifest], platformKinds);
  const main = files.find((one) => one.path.endsWith(".yaml")) ?? files[0];
  // A code model is two files, as the repository keeps it: its YAML, then its code (#531).
  const code = files.find((one) => one !== main && one.path.endsWith(".ts"));
  return {
    file: main?.path ?? "",
    content: `${main?.content ?? ""}${code ? `\n// ${code.path}\n${code.content}` : ""}`,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A value as JSON with every object's keys sorted, so two orders of the same keys read alike. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Whether two values are the same, whatever order their keys are in (#356). */
export const sameJson = (a: unknown, b: unknown) => canonical(a) === canonical(b);

/** How many times `part` stands in `text`. */
const count = (text: string, part: string) => text.split(part).length - 1;

/** What an item of a list is known by: its `id`, when it has one. */
const idOf = (item: unknown) =>
  isRecord(item) && typeof item.id === "string" ? item.id : undefined;

/**
 * Whether a change puts the mask where what is there holds a value the assistant was shown
 * masked: a text of `body` that holds `[redacted]` more often than the same text of `now`, where
 * `now` masked by `known` (as the assistant read it) holds it more often too. Items of a list are
 * matched by `id`, or by place. `[redacted]` in a new text, or over a text that held no masked
 * value, is the text the change gives.
 */
function masksHeldValue(body: unknown, now: unknown, known: Known): boolean {
  if (typeof body === "string") {
    if (typeof now !== "string") return false;
    const there = count(now, REDACTED);
    return count(body, REDACTED) > there && count(redactText(now, known), REDACTED) > there;
  }
  if (Array.isArray(body)) {
    if (!Array.isArray(now)) return false;
    return body.some((item, index) => {
      const id = idOf(item);
      const before = id === undefined ? now[index] : now.find((one) => idOf(one) === id);
      return masksHeldValue(item, before, known);
    });
  }
  if (isRecord(body) && isRecord(now))
    return Object.entries(body).some(([key, value]) => masksHeldValue(value, now[key], known));
  return false;
}

/**
 * A list's items in the order the base list has them, matched by `key`: the items the base has
 * first, in its order, then the new ones in the order they came.
 */
function followList(
  base: unknown[],
  proposed: unknown[],
  key: (item: unknown) => string,
): unknown[] {
  const place = new Map<string, number>();
  base.forEach((item, index) => {
    const k = key(item);
    if (!place.has(k)) place.set(k, index);
  });
  const known: { at: number; item: unknown }[] = [];
  const added: unknown[] = [];
  const taken = new Set<number>();
  for (const item of proposed) {
    const at = place.get(key(item));
    if (at === undefined || taken.has(at)) added.push(item);
    else {
      taken.add(at);
      known.push({ at, item: followOrder(base[at], item) });
    }
  }
  return [...known.sort((a, b) => a.at - b.at).map((one) => one.item), ...added];
}

/**
 * The proposed body in the base body's order (#356): an object's keys in the order the base has
 * them, new keys last; a list whose items all have an `id`, in the base list's order of ids, new
 * items last; and a flow's `edges`, whose order says nothing, in the base's order of the same
 * edges. A model that writes the same flow in another order then changes nothing, and the diff
 * on the card shows only what it did change. Nothing is added, removed or changed.
 *
 * A list without ids may mean its order (a branch's cases), so each of its items stays where it
 * is, and only the keys inside it follow the base.
 */
export function followOrder(base: unknown, proposed: unknown, flow = false): unknown {
  if (isRecord(base) && isRecord(proposed)) {
    const keys = [
      ...Object.keys(base).filter((key) => key in proposed),
      ...Object.keys(proposed).filter((key) => !(key in base)),
    ];
    const out: Record<string, unknown> = {};
    for (const key of keys) {
      const was = base[key];
      const now = proposed[key];
      out[key] =
        flow && key === "edges" && Array.isArray(was) && Array.isArray(now)
          ? followList(was, now, canonical)
          : followOrder(was, now);
    }
    return out;
  }
  if (Array.isArray(base) && Array.isArray(proposed)) {
    const withIds = (list: unknown[]) =>
      list.length > 0 && list.every((item) => idOf(item) !== undefined);
    if (withIds(base) && withIds(proposed)) {
      return followList(base, proposed, (item) => idOf(item) as string);
    }
    return proposed.map((item, index) => followOrder(base[index], item));
  }
  return proposed;
}

/** The keys of two maps whose values differ, or that one has and the other does not. */
const changedKeys = (before: Record<string, unknown>, after: Record<string, unknown>) =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => !sameJson(before[key], after[key]),
  );

/** The parts of a body a change touches, which an open editor checks before it applies them. */
function partsOf(
  kind: DraftKind,
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
): string[] {
  const was = before ?? {};
  if (kind === "flow") {
    const nodes = changedKeys(
      (was.nodes ?? {}) as Record<string, unknown>,
      (after.nodes ?? {}) as Record<string, unknown>,
    ).map((id) => `nodes/${id}`);
    const rest = changedKeys(
      { ...was, nodes: undefined, layout: undefined },
      { ...after, nodes: undefined, layout: undefined },
    );
    return [...nodes, ...rest];
  }
  if (kind === "table") {
    const columns = changedKeys(
      (was.columns ?? {}) as Record<string, unknown>,
      (after.columns ?? {}) as Record<string, unknown>,
    ).map((name) => `columns/${name}`);
    return [
      ...columns,
      ...changedKeys({ ...was, columns: undefined }, { ...after, columns: undefined }),
    ];
  }
  return changedKeys(was, after);
}

/**
 * The tab of the model editor a change to these keys of a model is made on (#686): Columns for
 * its columns, what shows a row and its indexes, Tests for its tests, Access for its row rules.
 * A change across tabs, or to the SQL or the rail's settings, opens the editor as it was left.
 */
export function modelTabOf(parts: readonly string[]): string | undefined {
  const TAB: Record<string, string> = {
    columns: "columns",
    display: "columns",
    indexes: "columns",
    tests: "tests",
    rules: "access",
  };
  const tabs = new Set(parts.map((part) => TAB[part.split("/")[0] ?? ""]));
  const [only] = tabs;
  return tabs.size === 1 ? only : undefined;
}

/**
 * The draft's address in the console, in its editor: for a flow, at a step; for a model, on a
 * tab of the editor (`columns`, `tests` or `access`).
 */
export function editorLink(
  workspace: WorkspaceRef,
  kind: DraftKind,
  path: string,
  step?: string,
): string {
  const root = `/t/${workspace.tenantId}/workspaces/${workspace.id}`;
  const at = encodeURI(path);
  switch (kind) {
    case "flow":
      return `${root}/flows/edit/${at}${step ? `?step=${encodeURIComponent(step)}` : ""}`;
    case "script":
      return `${root}/scripts/edit/${at}`;
    case "model":
      return `${root}/pipelines/edit/${at}${step ? `?tab=${encodeURIComponent(step)}` : ""}`;
    case "table":
      // The table's screen shows its draft's definition (#272); the Deploy screen lists it too.
      return `${root}/tables/${at}?view=definition`;
    case "dashboard":
      return `${root}/dashboards/at/${at}`;
    case "interface":
      return `${root}/screens/${at}`;
    case "doc":
      return `${root}/docs/edit/${at}`;
    case "query":
      return `${root}/queries?query=${encodeURIComponent(path)}`;
    case "schedule":
    case "trigger":
      return `${root}/resources/edit/${kind}/${at}`;
    case "app":
      return `${root}/apps`;
    // A folder's file is edited on its folder's page.
    case "folder":
      return `${root}/resources/f/${encodeURI(path.replace(/\/folder$/, ""))}`;
  }
}

/** The Deploy screen, where every draft is listed and deployed. */
export const deployScreen = (workspace: WorkspaceRef) =>
  `/t/${workspace.tenantId}/workspaces/${workspace.id}/release`;

/**
 * One entry of a deploy's refusal, in words: a bundle's check names the resource first
 * ("inventory/large-orders (flow) /body/nodes/approve/title …"), which is said as the step and
 * field, as the editor says it.
 */
export function refusalWords(entry: { path: string; message: string }): string {
  const text = `${entry.path} ${entry.message}`;
  const named = /^(\S+) \(([a-z_]+)\) (\/body\/.*)$/s.exec(text);
  return named ? `${named[1]}: ${inWords(named[3] as string)}` : inWords(text);
}

/** What the flow editor knows of the workspace, read for its checker: forms, groups and flows. */
async function flowFacts(kernel: Kernel, workspace: WorkspaceRef) {
  const { db } = kernel;
  const [deployed, drafts, groups] = await Promise.all([
    db
      .selectFrom("resource")
      .select(["kind", "path", "body"])
      .where("workspace_id", "=", workspace.id)
      .where("kind", "in", ["script", "flow"])
      .execute(),
    db
      .selectFrom("resource_draft")
      .select(["kind", "path", "body", "deleted"])
      .where("workspace_id", "=", workspace.id)
      .where("kind", "in", ["script", "flow"])
      .execute(),
    db
      .selectFrom("principal_group")
      .select("key")
      .where("tenant_id", "=", workspace.tenantId)
      .execute(),
  ]);
  const byPath = new Map<string, { kind: string; body: Record<string, unknown> }>();
  for (const row of deployed)
    byPath.set(row.path, { kind: row.kind, body: row.body as Record<string, unknown> });
  for (const row of drafts) {
    if (row.deleted) byPath.delete(row.path);
    else byPath.set(row.path, { kind: row.kind, body: row.body as Record<string, unknown> });
  }
  const specs = new Map<string, ProblemSpec>();
  const flowStarts = new Map<string, { starts: string[] }>();
  for (const [path, one] of byPath) {
    if (one.kind === "script") {
      specs.set(path, { input: (one.body.input ?? {}) as ProblemSpec["input"] });
    } else {
      const nodes = Object.values(
        (flowToRead(one.body).nodes ?? {}) as Record<string, ProblemNode>,
      );
      flowStarts.set(path, {
        starts: nodes.flatMap((node) =>
          node.type === "trigger" ? [String((node.trigger as { type?: unknown })?.type ?? "")] : [],
        ),
      });
    }
  }
  return { specs, groups: new Set(groups.map((row) => row.key)), flows: flowStarts };
}

/** What the flow editor would say is wrong with a flow, in its words, each with its step. */
export async function flowProblemsOf(
  kernel: Kernel,
  workspace: WorkspaceRef,
  body: Record<string, unknown>,
) {
  const facts = await flowFacts(kernel, workspace);
  const { own, manifest } = flowProblems(
    (body.nodes ?? {}) as Record<string, ProblemNode>,
    (body.edges ?? []) as ProblemEdge[],
    facts.specs,
    facts.groups,
    facts.flows,
  );
  return [...own, ...manifest];
}

/** A change the tool would make, checked as far as it can be without writing, and its card. */
interface Prepared {
  kind: DraftKind;
  path: string;
  title?: string | undefined;
  body: Record<string, unknown>;
  proposal: DraftProposal;
  summary: string;
}

/** What each kind is called on a card: "Save a draft of the schedule `…`". */
const NOUNS: Record<DraftKind, string> = {
  flow: "flow",
  script: "script",
  table: "table",
  model: "model",
  dashboard: "dashboard",
  app: "app",
  interface: "interface",
  doc: "page of documentation",
  query: "query",
  schedule: "schedule",
  trigger: "trigger",
  folder: "folder file",
};

const MANUAL_STEPS = ["update", "create", "delete"];
const RUN_STEPS = ["script", "flow"];

/** The steps of a page's actions anywhere in a body: whether any run code, and whether any change rows. */
function actionsOf(body: unknown, found = { runs: false, rows: false }) {
  if (Array.isArray(body)) for (const item of body) actionsOf(item, found);
  else if (isRecord(body)) {
    if (typeof body.do === "string") {
      if (RUN_STEPS.includes(body.do)) found.runs = true;
      if (MANUAL_STEPS.includes(body.do)) found.rows = true;
    }
    for (const value of Object.values(body)) actionsOf(value, found);
  }
  return found;
}

/** What a start of a flow, or a trigger or schedule, does by itself once deployed, in words. */
function startWords(
  start: Record<string, unknown>,
  what: string,
  enabled: boolean,
): string | undefined {
  if (!enabled) return undefined;
  if (start.type === "webhook") {
    const verify = isRecord(start.verify) ? start.verify : undefined;
    return `It opens a public address. Anyone who has the address can call it to start ${what}.${verify ? ` Each request must be signed with the secret ${codeSpan(String(verify.secret))}.` : " Requests are not checked for a signature."}`;
  }
  if (start.type === "form") {
    return start.access === "signed_in"
      ? `It serves a form, to people signed in to the tenant's portal, that starts ${what}.`
      : `It serves a public form: anyone with its address can send it to start ${what}.`;
  }
  if (start.type === "schedule" || typeof start.cron === "string") {
    const zone = typeof start.timezone === "string" ? start.timezone : "UTC";
    return `It starts ${what} on its own, at ${codeSpan(String(start.cron))} (${literal(zone)}).`;
  }
  if (start.type === "event") {
    return `It starts ${what} on its own, each time the event ${codeSpan(String(start.event))} is published.`;
  }
  return undefined;
}

/** The kinds the tool drafts for whoever holds only `interface:write` or `doc:write`. */
const HELD_KINDS = { interface: ["interface", "app"], doc: ["doc", "app"] } as const;

/**
 * The tool that drafts, offered to someone who may write the workspace's resources, or only its
 * interfaces or documentation: then only those kinds are offered (#376).
 */
export const draftTools: ToolSource = async (kernel, caller, workspace, chat) => {
  if (!workspace) return [];
  const at = { tenantId: workspace.tenantId, workspaceId: workspace.id };
  let kinds: DraftKind[];
  if (await caller.allowed("resource:write", at)) {
    // A script without `code:write` is refused in the editor's words, which say what it needs.
    kinds = [...DRAFT_KINDS];
  } else {
    const held = new Set<DraftKind>([
      ...((await caller.allowed("interface:write", at)) ? HELD_KINDS.interface : []),
      ...((await caller.allowed("doc:write", at)) ? HELD_KINDS.doc : []),
    ]);
    kinds = DRAFT_KINDS.filter((kind) => held.has(kind));
  }
  if (kinds.length === 0) return [];
  return makeDraftTools(kernel, caller, workspace, chat, kinds);
};

export function makeDraftTools(
  kernel: Kernel,
  caller: Caller,
  workspace: WorkspaceRef,
  chat?: ToolChat,
  kinds: readonly DraftKind[] = DRAFT_KINDS,
): AssistantTool[] {
  /** The resources of a kind, as a deploy would find them: what is deployed, with the drafts over it. */
  async function standingOf(kind: string) {
    const [deployed, drafts] = await Promise.all([
      kernel.db
        .selectFrom("resource")
        .select(["path", "body"])
        .where("workspace_id", "=", workspace.id)
        .where("kind", "=", kind)
        .execute(),
      kernel.db
        .selectFrom("resource_draft")
        .select(["path", "body", "deleted"])
        .where("workspace_id", "=", workspace.id)
        .where("kind", "=", kind)
        .execute(),
    ]);
    const byPath = new Map<string, Record<string, unknown>>();
    for (const row of deployed) byPath.set(row.path, row.body as Record<string, unknown>);
    for (const row of drafts) {
      if (row.deleted) byPath.delete(row.path);
      else byPath.set(row.path, row.body as Record<string, unknown>);
    }
    return byPath;
  }

  /** Whether anyone may open the app at `path` without signing in: a binding to `anonymous`. */
  async function isPublic(path: string): Promise<boolean> {
    const bindings = await standingOf("binding");
    return [...bindings.values()].some(
      (one) =>
        one.resource === path &&
        (one.principal as { type?: unknown } | undefined)?.type === "anonymous",
    );
  }

  /**
   * What the draft does outside once it is deployed, for the card (#376): a schedule or a trigger
   * that starts runs by itself, a public address or form, actions that run code or change rows,
   * an app or a site anyone may open. A flow says only the starts its change adds or changes.
   */
  async function reachesOf(
    kind: DraftKind,
    path: string,
    body: Record<string, unknown>,
    before: Record<string, unknown> | null,
  ): Promise<string[]> {
    const said: string[] = [];
    const enabled = body.enabled !== false;
    if (kind === "schedule") {
      const what =
        typeof body.flow === "string"
          ? `the flow ${codeSpan(body.flow)}`
          : `the script ${codeSpan(String(body.script))}`;
      const words = startWords(body, what, enabled);
      if (words) said.push(words);
    } else if (kind === "trigger") {
      const words = startWords(body, `the script ${codeSpan(String(body.script))}`, enabled);
      if (words) said.push(words);
    } else if (kind === "flow") {
      const nodes = (flowToRead(body).nodes ?? {}) as Record<string, Record<string, unknown>>;
      const was = (before?.nodes ?? {}) as Record<string, unknown>;
      for (const [name, node] of Object.entries(nodes)) {
        if (node.type !== "trigger" || !isRecord(node.trigger)) continue;
        if (sameJson(was[name], node)) continue;
        const words = startWords(
          node.trigger,
          `the flow from its step ${codeSpan(name)}`,
          node.trigger.enabled !== false,
        );
        if (words) said.push(words);
      }
    } else if (kind === "model") {
      // A model's schedule runs it, and so writes its table, by itself once deployed (#531).
      const was = Array.isArray(before?.triggers) ? before.triggers : [];
      for (const trigger of Array.isArray(body.triggers) ? body.triggers : []) {
        if (!isRecord(trigger) || was.some((one) => sameJson(one, trigger))) continue;
        const words = startWords(trigger, `a run of the model ${codeSpan(path)}`, true);
        if (words) said.push(words);
      }
    } else if (kind === "interface" || kind === "dashboard") {
      const { runs, rows } = actionsOf(kind === "interface" ? body.pages : body.widgets);
      const does = [runs ? "run scripts or flows" : "", rows ? "change rows" : ""].filter(Boolean);
      if (does.length > 0) {
        said.push(
          `Its ${kind === "interface" ? "pages have actions" : "widgets have actions"} that ${does.join(" and ")}: whoever may open ${kind === "interface" ? "the app" : "the dashboard"} can use them.`,
        );
      }
      if (kind === "interface") {
        const apps = await standingOf("app");
        for (const [appPath, app] of apps) {
          if (app.interface === path && (await isPublic(appPath))) {
            said.push(
              `It is served by the public app ${codeSpan(appPath)}: anyone with its address can open it, without signing in.`,
            );
          }
        }
      }
    } else if (kind === "app") {
      if (body.published !== false && (await isPublic(path))) {
        said.push(
          typeof body.docs === "string"
            ? "The documentation site is public: anyone with its address can read it, without signing in."
            : "It is public: anyone with its address can open it, without signing in.",
        );
      }
    } else if (kind === "doc") {
      const folder = path.split("/")[0];
      const apps = await standingOf("app");
      for (const [appPath, app] of apps) {
        if (app.docs === folder && app.published !== false && (await isPublic(appPath))) {
          said.push(
            `It is a page of the public documentation site ${codeSpan(appPath)}: anyone can read it, without signing in.`,
          );
        }
      }
    }
    return said;
  }

  /**
   * A model's card (#409): how it writes, what its SQL reads, what reads its derived table, and
   * what the check every deploy runs (`checkWorkspaceModel`, the model editor's) finds wrong with
   * it, among the workspace's tables and models with their drafts in place. A draft is held as it
   * is, unfinished, as the editor holds it: what is wrong is said, and a deploy refuses it.
   */
  async function modelCardOf(path: string, body: Record<string, unknown>): Promise<ModelCard> {
    const model = body as unknown as ModelBody;
    const [checked, readers, tried] = await Promise.all([
      checkWorkspaceModel(kernel.db, workspace.id, { path, body: model }),
      tableReaders(kernel.db, workspace.id, path, { drafts: true, leaveOut: path }),
      // Its tests tried on the rows its SELECT gives now, so a test is checked before it is
      // proposed (#669).
      typeof model.sql === "string" && Array.isArray(model.tests) && model.tests.length > 0
        ? previewTestsAs(kernel, caller, workspace, { path, sql: model.sql, tests: model.tests })
        : undefined,
    ]);
    const mode = body.writeMode;
    const by = model.incremental?.by;
    return {
      writeMode: mode === "append" || mode === "merge" || mode === "history" ? mode : "replace",
      ...(Array.isArray(body.mergeKey) ? { mergeKey: body.mergeKey.map(String) } : {}),
      inputs: checked.inputs.map((one) => one.name),
      ...(typeof by === "string"
        ? {
            incremental: {
              by,
              ...(model.incremental?.lookback !== undefined
                ? { lookback: model.incremental.lookback }
                : {}),
            },
          }
        : {}),
      ...(typeof model.partition === "string"
        ? {
            partition: {
              grain: model.partition,
              ...(typeof model.keep === "string" ? { keep: model.keep } : {}),
            },
          }
        : {}),
      ...(isRecord(model.extract)
        ? {
            extract: {
              source: String(model.extract.source),
              table: String(model.extract.table),
              ...(checked.extract?.lines.length ? { notes: checked.extract.lines } : {}),
            },
          }
        : {}),
      ...(isCodeKind("model", body)
        ? {
            code: {
              connections: (model.uses?.connections ?? []).map(String),
              sources: (model.uses?.sources ?? []).map(String),
            },
          }
        : {}),
      readers,
      problems: checked.problems.map((one) => {
        // A message that quotes the SQL, or is Postgres's own, is shown as text: escaped whole.
        const said = one.verbatim
          ? literal(one.sentence ?? one.message)
          : (one.sentence ?? one.message);
        return one.line !== undefined
          ? `on line ${one.line}, column ${one.column ?? 1} of its SQL: ${said}`
          : `in ${one.field ? codeSpan(one.field) : "its body"}: ${said}`;
      }),
      ...(tried
        ? {
            tests: tried.map((one) => ({
              test: testLabel(model.tests?.[one.index] as ModelTest),
              passed: one.passed,
              broke: one.broke,
              ...(one.error !== null ? { error: one.error } : {}),
            })),
          }
        : {}),
    };
  }

  /**
   * Checks a change before it is proposed, reads what is there, and writes the card. Throws the
   * editor's refusal: a production workspace, the permission for the kind, `code:write`,
   * standing, a body that is not valid, a path that is taken, a resource of another kind.
   */
  async function prepare(
    kind: DraftKind,
    path: string,
    makeBody: (now: Record<string, unknown> | null) => Record<string, unknown>,
    options: { create?: boolean | undefined; title?: string | undefined },
  ): Promise<Prepared> {
    // Whoever has the draft open sees that the assistant prepares a change to it (#276).
    await sayAssistantIn(kernel, caller, chat, workspace, path, "preparing");
    await devWorkspace(kernel.db, workspace);
    const { draft, resource } = await standing(kernel, workspace, path);
    if (options.create && (draft || resource)) {
      throw pathTaken(path, draft?.kind ?? resource?.kind ?? kind);
    }
    const there = draft?.kind ?? resource?.kind;
    if (there && there !== kind) {
      throw conflict(`${path} is a ${there}. A resource cannot change kind.`);
    }
    // Kept in the repository: changed there, never drafted by the assistant (#462). A draft over
    // it is a take-over a person began in its editor, and is drafted like any other.
    const kept = inRepository(resource);
    if (kept && resource && !draft) {
      // A script the repository built without its source cannot be taken over, as its editor says.
      const takeable = !(
        isCodeKind(kind, resource.body) && !(resource.body as { source?: unknown }).source
      );
      throw conflict(
        `${keptInRepository("draft", kept, `\`${path}\``)}: the assistant does not draft it.${
          takeable
            ? ` To change it in the console instead, a person takes it over in its editor.`
            : ""
        }`,
      );
    }
    if (kind === "script") await mayWriteCode(kernel, caller, workspace);
    const now = draft
      ? draft.deleted
        ? null
        : (draft.body as Record<string, unknown>)
      : ((resource?.body as Record<string, unknown> | undefined) ?? null);
    const given = makeBody(now);
    // A code model carries code, as a script does (decision 0017): its card asks the same (#531).
    if (kind !== "script" && isCodeKind(kind, given)) await mayWriteCode(kernel, caller, workspace);
    // Someone who may write only interfaces or documentation drafts only those (#376).
    await mayDraft(kernel, caller, workspace, { kind, path, body: given });
    await requireStanding(kernel, caller, workspace, [{ kind, path, body: given }]);
    const key = draft?.key ?? resource?.key ?? (await keyForNew(kernel.db, workspace.id, path));
    const checked = checkedDraftBody(
      kernel,
      workspace,
      { kind, schemaVersion: schemaVersionOf(kind), path, body: given },
      key,
    );
    // In the order of what is there, so a change that only reorders it shows as none (#356).
    const body = now
      ? (followOrder(now, checked, kind === "flow") as Record<string, unknown>)
      : checked;

    // What the assistant reads is masked: a body that holds `[redacted]` where what is there holds
    // a value would write the mask over it.
    if (
      now &&
      JSON.stringify(body).includes(REDACTED) &&
      masksHeldValue(
        body,
        now,
        await heldKnown(kernel, kernel.db, {
          tenantId: workspace.tenantId,
          workspaceId: workspace.id,
        }),
      )
    ) {
      throw badRequest(
        `The change puts ${REDACTED} in \`${path}\`, where the assistant saw a masked value. Saving it would replace the real value with the mask. Give only the parts that change with \`changes\`, and leave out the masked parts. A person changes a masked value in the editor.`,
      );
    }
    const isNew = !draft && !resource;
    const source = (one: Record<string, unknown> | null) =>
      String(((one?.source ?? {}) as { code?: unknown }).code ?? "");
    const before = kind === "script" ? { file: "", content: source(now) } : fileOf(kind, path, now);
    const after =
      kind === "script" ? { file: "", content: source(body) } : fileOf(kind, path, body);
    const reaches = await reachesOf(kind, path, body, now);
    const model = kind === "model" ? await modelCardOf(path, body) : undefined;
    const proposal: DraftProposal = {
      kind,
      path,
      file: kind === "script" ? `${path}.ts` : after.file,
      before: before.content,
      after: after.content,
      beforeLabel: draft
        ? draft.deleted
          ? "The draft, which removes it"
          : `The draft, revision ${draft.revision}`
        : resource
          ? "Deployed"
          : "Nothing yet",
      afterLabel: "The assistant's draft",
      base: { revision: draft?.revision ?? null, create: isNew },
      parts: partsOf(kind, now, body),
      body: { before: now, after: body },
      link: editorLink(
        workspace,
        kind,
        path,
        kind === "model" ? modelTabOf(partsOf(kind, now, body)) : undefined,
      ),
      ...(reaches.length > 0 ? { reaches } : {}),
      ...(model ? { model } : {}),
    };
    const changed = changedLines(before.content, after.content);
    let summary: string;
    if (kind === "table") {
      const columnsBefore = (now?.columns ?? {}) as TableBody["columns"];
      const columnsAfter = (body.columns ?? {}) as TableBody["columns"];
      const added = Object.keys(columnsAfter).filter((name) => !(name in columnsBefore));
      const removed = Object.keys(columnsBefore).filter((name) => !(name in columnsAfter));
      const altered = Object.keys(columnsAfter).filter(
        (name) => name in columnsBefore && !sameJson(columnsBefore[name], columnsAfter[name]),
      );
      const said = [
        added.length ? `adds the column${added.length === 1 ? "" : "s"} ${named(added)}` : "",
        removed.length
          ? `removes the column${removed.length === 1 ? "" : "s"} ${named(removed)}`
          : "",
        altered.length
          ? `changes the column${altered.length === 1 ? "" : "s"} ${named(altered)}`
          : "",
      ].filter(Boolean);
      summary = isNew
        ? `Save a draft of the table \`${path}\` (new). ${NOT_IN_DATABASE}`
        : said.length > 0
          ? `Save a draft that ${said.join(", and ")} ${said.length > 1 ? "of" : added.length ? "to" : removed.length ? "from" : "of"} \`${path}\`. ${NOT_IN_DATABASE}`
          : `Save a draft of the table \`${path}\`: ${lines(changed)} changed. ${NOT_IN_DATABASE}`;
    } else {
      const after = savesCode(kind, body) ? codeRuns(kind) : NOT_DEPLOYED;
      if (isNew) {
        summary = `Save a draft of the ${NOUNS[kind]} \`${path}\` (new). ${after}`;
      } else if (changed === 0 && proposal.parts.length === 0) {
        summary = `Save a draft of \`${path}\` as it is: nothing in it changes. ${after}`;
      } else {
        summary = `Save a draft of \`${path}\`: ${lines(changed)} changed. ${after}`;
      }
    }
    if (model && model.problems.length > 0) {
      const n = model.problems.length;
      summary += ` A deploy would refuse it as it is: ${n === 1 ? "1 problem" : `${n} problems`}, the first ${model.problems[0]}`;
    }
    const failing = (model?.tests ?? []).filter((one) => !one.passed);
    if (failing.length > 0) {
      const said = failing
        .map((one) =>
          one.error !== undefined
            ? `${codeSpan(one.test)} could not be tried: ${literal(one.error)}`
            : `${codeSpan(one.test)} breaks on ${one.broke === 1 ? "1 row" : `${one.broke} rows`}`,
        )
        .join("; ");
      summary += ` On the preview, over the rows you can see, ${failing.length === 1 ? "a test does not pass" : `${failing.length} tests do not pass`}: ${said}.`;
    }
    return { kind, path, title: options.title, body, proposal, summary };
  }

  /**
   * Saves what was proposed, over the revision it read then; reports the editor's problems, what
   * a deploy would refuse, and where the draft is. Never deploys, and never says a webhook's
   * address: it is made at deploy, and the trigger's page shows it.
   */
  async function save(prepared: Prepared, proposal: DraftProposal | undefined): Promise<JSONValue> {
    // Saved over what the person saw on the card; without a card (nothing proposed), over what is there now.
    const base = proposal?.base ?? prepared.proposal.base;
    const saved = await saveDraftAs(kernel, caller, workspace, {
      kind: prepared.kind,
      schemaVersion: schemaVersionOf(prepared.kind),
      path: prepared.path,
      body: prepared.body,
      ...(base.revision !== null ? { revision: base.revision } : {}),
      ...(base.create ? { create: true } : {}),
      ...(prepared.title !== undefined ? { title: prepared.title } : {}),
      // A worker reads a script or a code model by running its code: only once a person pressed
      // Do it on its card, never for a save nobody confirmed. Otherwise its editor reads it.
      readCode: chat?.actionId !== undefined && chat.mode === undefined,
    });
    const card =
      prepared.kind === "model"
        ? await modelCardOf(saved.draft.path, saved.draft.body as Record<string, unknown>)
        : undefined;
    const problems =
      prepared.kind === "flow"
        ? await flowProblemsOf(kernel, workspace, saved.draft.body as Record<string, unknown>)
        : card
          ? card.problems.map((message) => ({ message, node: undefined }))
          : (saved.problems ?? []).map((one) => ({
              message: inWords(`${one.path} ${one.message}`.trim()),
              node: undefined,
            }));
    const at = { tenantId: workspace.tenantId, workspaceId: workspace.id };
    const preview = (await caller.allowed("deployment:read", at))
      ? await previewDrafts(kernel, caller, workspace, [prepared.path])
      : undefined;
    const step = problems.find((one) => one.node)?.node;
    const reaches = prepared.proposal.reaches ?? [];
    return {
      saved: {
        kind: prepared.kind,
        path: saved.draft.path,
        revision: saved.draft.revision,
        new: base.create,
      },
      deployed: false,
      said:
        prepared.kind === "table"
          ? `Saved as a draft. Nothing changed in the database: it changes when someone deploys the draft from the Deploy screen.`
          : prepared.kind === "model"
            ? `Saved as a draft. Nothing is deployed: its derived table is made, or changed, when someone deploys the draft. The person checks it and previews its rows in its editor.`
            : `Saved as a draft. Nothing is deployed: the person reviews, tests and deploys it in its editor.`,
      ...(reaches.length > 0 ? { onceDeployed: reaches } : {}),
      problems: problems.map((one) => ({
        message: one.message,
        ...(one.node ? { step: one.node } : {}),
      })),
      // What the extract editor's check says of the columns it copies, to pass on (#601).
      ...(card?.extract?.notes ? { notes: card.extract.notes } : {}),
      ...(preview
        ? {
            deploy: preview.possible
              ? { possible: true }
              : {
                  possible: false,
                  refusal: preview.refusal?.detail ?? "",
                  errors: (preview.refusal?.errors ?? []).map((one) => refusalWords(one)),
                },
          }
        : {}),
      link: editorLink(
        workspace,
        prepared.kind,
        saved.draft.path,
        prepared.kind === "model" ? modelTabOf(prepared.proposal.parts) : step,
      ),
      deployScreen: deployScreen(workspace),
      ...(saved.schemaTaskId
        ? {
            schemaTaskId: saved.schemaTaskId,
            schemas: "The script's input and output will be read from its code.",
          }
        : {}),
    } as JSONValue;
  }

  /**
   * What `changes` are applied to (#373): what is there now when proposing; at Do it, what the
   * card was proposed over, so the save is the change the person saw, and a draft saved since is
   * refused by its revision, as a whole body is.
   */
  const baseOf = (now: Record<string, unknown> | null, proposal: DraftProposal | undefined) =>
    proposal ? proposal.body.before : now;

  /** The body the call gives, from `body`, `changes` or `source`, over what is there. */
  const bodyOf = (
    kind: DraftKind,
    input: Record<string, unknown>,
    now: Record<string, unknown> | null,
    proposal: DraftProposal | undefined,
  ): Record<string, unknown> => {
    const base = baseOf(now, proposal);
    if (input.source !== undefined) {
      if (kind !== "script" && kind !== "doc" && kind !== "model") {
        throw badRequest(
          `Only a script, a code model or a page of documentation is given as \`source\`: give the ${NOUNS[kind]}'s \`body\`, or its \`changes\`.`,
        );
      }
      if (input.changes !== undefined) {
        throw badRequest("Give the whole `source`, or `changes`: not both.");
      }
      const code = String(input.source);
      if (kind === "doc") return { source: code };
      if (kind === "model") {
        // A code model (decision 0017, #531): its TypeScript, and what `body` says of it; what it
        // was otherwise stays, less a SQL model's SELECT and an extract's table, which it has not.
        const { sql: _sql, extract: _extract, ...kept } = base ?? {};
        return {
          ...kept,
          ...(isRecord(input.body) ? input.body : {}),
          language: "typescript",
          source: { language: "typescript", code },
        };
      }
      // A script's description, input and output stay as they are, unless `body` gives them.
      return {
        ...(base ?? NEW_SCRIPT),
        ...(isRecord(input.body) ? input.body : {}),
        source: { language: "typescript", code },
      };
    }
    if (kind === "script" && isRecord(input.body))
      return { ...(base ?? NEW_SCRIPT), ...input.body };
    return bodyFrom(input, base, NOUNS[kind], (body) =>
      kind === "flow"
        ? // Which way it is drawn, where its steps are and what it says of itself stay as the
          // person left them, unless the change gives them.
          {
            ...(now?.direction !== undefined ? { direction: now.direction } : {}),
            ...(now?.layout !== undefined ? { layout: now.layout } : {}),
            ...(now?.description !== undefined ? { description: now.description } : {}),
            ...body,
          }
        : body,
    );
  };

  const prepareOf = (input: Record<string, unknown>, proposal?: DraftProposal) => {
    const kind = input.kind as DraftKind;
    if (!kinds.includes(kind)) {
      throw forbiddenBecause(
        `You may not draft a ${NOUNS[kind] ?? String(kind)} here: you may draft ${kinds.map((one) => NOUNS[one]).join(", ")}.`,
      );
    }
    // A folder's file is at `<folder>/folder`: a folder's own path is taken to mean its file.
    const asked = String(input.path);
    const path =
      kind === "folder" && folderOfFilePath(asked) === undefined ? folderFilePath(asked) : asked;
    return prepare(kind, path, (now) => bodyOf(kind, input, now, proposal), {
      create: input.create === true,
      title: input.title as string | undefined,
    });
  };

  /**
   * Whether a call saves code (`savesCode`): a script, or a model that is a code model now, or
   * whose body, once the call's `source`, `body` or `changes` are applied to what is there, is
   * one. So no change Auto makes by itself has code before or after it, and its Undo never puts
   * code back. One that cannot be told is taken as code, and so asks.
   */
  const callSavesCode = async (input: Record<string, unknown>): Promise<boolean> => {
    const kind = input.kind as DraftKind;
    if (kind === "script") return true;
    if (kind !== "model") return false;
    try {
      const { draft, resource } = await standing(kernel, workspace, String(input.path));
      const now = draft
        ? draft.deleted
          ? null
          : (draft.body as Record<string, unknown>)
        : ((resource?.body as Record<string, unknown> | undefined) ?? null);
      // A change that takes code out asks too: its Undo would put the code back.
      return savesCode(kind, now) || savesCode(kind, bodyOf(kind, input, now, undefined));
    } catch {
      return true;
    }
  };

  const tool: AssistantTool = {
    name: "draft_resource",
    description: `Save a draft of a resource by its path: the draft its editor saves, with the same checks. It never deploys: the person reviews, tests and deploys it. Read what is there first. Give \`body\`, the whole body (for a new one, with \`create\`), or \`changes\` to part of it. A table's body is its whole definition: a column left out is removed. A model's body: \`sql\`, one SELECT naming tables by path, or \`extract\` (\`source\`, \`table\`); \`writeMode\` (replace, append, or merge or history on \`mergeKey\`); \`incremental\` (\`by\`) reads new rows only; \`partition\` (day, week, month) and \`keep\` cut its table; a test of \`type: sql\` has a \`name\` and \`sql\`, a SELECT of the rows of \`this\` that break its rule. A script or a code model is given as \`source\`, its whole TypeScript, and a page of documentation as \`source\`, its file. A folder's body: \`description\`, \`icon\`, \`order\`. If saving answers that someone saved the draft since, read it again and offer to propose the change from the new version.`,
    inputSchema: {
      type: "object",
      properties: {
        kind: { enum: [...kinds] },
        path: { type: "string", pattern: PATH_PATTERN, maxLength: 255 },
        title: { type: "string", minLength: 1, maxLength: 200, description: "What people read." },
        body: { type: "object" },
        changes: CHANGES_SCHEMA,
        source: { type: "string", minLength: 1, maxLength: 200_000 },
        create: { type: "boolean", description: "A new one: a path that is taken is refused." },
      },
      required: ["kind", "path"],
      additionalProperties: false,
    },
    effect: "draft",
    permission: "resource:write",
    // Drafts are for a development workspace: in production the tool is never usable, so it is
    // not offered (#390). Which kinds it offers follows what the person may write (`kinds`).
    needs: { any: ["resource:write", "interface:write", "doc:write"], dev: true },
    describe: async (input): Promise<Summary> => {
      const prepared = await prepareOf(input);
      return { summary: prepared.summary, diff: prepared.proposal as unknown as JSONValue };
    },
    call: async (input, options) => {
      const proposal = options?.proposal as DraftProposal | undefined;
      return save(await prepareOf(input, proposal), proposal);
    },
    // A draft of code has the effect `code`, which asks in both modes: a worker runs the code
    // once it is saved (decision 0010, 3). Every gate reads the tool this returns.
    resolve: async (input) => ({
      tool: (await callSavesCode(input)) ? savingCode : tool,
      input,
    }),
  };
  const { resolve: _resolve, ...plain } = tool;
  const savingCode: AssistantTool = { ...plain, effect: "code" };
  return [tool];
}
