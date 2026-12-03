/**
 * The assistant's drafting tools (#266, decision 0010, 4): `draft_flow`, `draft_script` and
 * `draft_table`. Each saves a draft, the same draft the editor would save, through the editors'
 * own save (`saveDraftAs`) and so with every check it makes; and none deploys.
 *
 * - **Before proposing** (`describe`), a tool checks what it can without writing: a dev
 *   workspace, `code:write` for a script, the standing check, the body as the kind's schema and
 *   the editor's own checks hold it, and `path_taken` for something new. A refusal here is the
 *   model's answer, and no card is drawn. Otherwise it reads the draft there is now (its
 *   revision) and writes the card: the summary, and the diff of the repository file before and
 *   after, from `renderResourceFiles`.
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
  inWords,
  PATH_PATTERN,
  type ProblemEdge,
  type ProblemNode,
  type ProblemSpec,
  platformKinds,
  renderResourceFiles,
  type TableBody,
} from "@volvel/manifest";
import { checkedDraftBody, devWorkspace, pathTaken } from "../authoring.js";
import { mayWriteCode, previewDrafts, saveDraftAs } from "../drafts.js";
import { conflict } from "../errors.js";
import type { WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import { requireStanding } from "../pages/standing.js";
import { bodyFrom, CHANGES_SCHEMA } from "./patch.js";
import { sayAssistantIn } from "./presence.js";
import type { AssistantTool, Caller, Summary, ToolChat, ToolSource } from "./tools.js";

/** What nothing deployed means, said on every card of a draft (POLISH-010). */
const NOT_DEPLOYED = "Nothing changes in the running workspace until someone deploys it.";
const NOT_IN_DATABASE = "Nothing changes in the database until it is deployed.";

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
  kind: "flow" | "script" | "table";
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
      .select(["kind", "key", "body", "title"])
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
  const manifest: BundleManifest = { kind, schemaVersion: 1, path, ownership: "ui", body };
  const files = renderResourceFiles([manifest], platformKinds);
  const main = files.find((one) => one.path.endsWith(".yaml")) ?? files[0];
  return { file: main?.path ?? "", content: main?.content ?? "" };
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

/** What an item of a list is known by: its `id`, when it has one. */
const idOf = (item: unknown) =>
  isRecord(item) && typeof item.id === "string" ? item.id : undefined;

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
  kind: "flow" | "script" | "table",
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

/** The draft's address in the console, in its editor. */
export function editorLink(
  workspace: WorkspaceRef,
  kind: "flow" | "script" | "table",
  path: string,
  step?: string,
): string {
  const root = `/t/${workspace.tenantId}/workspaces/${workspace.id}`;
  if (kind === "flow") {
    return `${root}/flows/edit/${encodeURI(path)}${step ? `?step=${encodeURIComponent(step)}` : ""}`;
  }
  if (kind === "script") return `${root}/scripts/edit/${encodeURI(path)}`;
  // The table's screen shows its draft's definition (#272); the Deploy screen lists it too.
  return `${root}/tables/${encodeURI(path)}?view=definition`;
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
      const nodes = Object.values((one.body.nodes ?? {}) as Record<string, ProblemNode>);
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
  kind: "flow" | "script" | "table";
  path: string;
  title?: string | undefined;
  body: Record<string, unknown>;
  proposal: DraftProposal;
  summary: string;
}

/** The tools that draft, offered to someone who may write the workspace's resources. */
export const draftTools: ToolSource = async (kernel, caller, workspace, chat) => {
  if (!workspace) return [];
  const at = { tenantId: workspace.tenantId, workspaceId: workspace.id };
  // Someone who may write only interfaces or documentation drafts none of these kinds.
  if (!(await caller.allowed("resource:write", at))) return [];
  return makeDraftTools(kernel, caller, workspace, chat);
};

export function makeDraftTools(
  kernel: Kernel,
  caller: Caller,
  workspace: WorkspaceRef,
  chat?: ToolChat,
): AssistantTool[] {
  /**
   * Checks a change before it is proposed, reads what is there, and writes the card. Throws the
   * editor's refusal: a production workspace, `code:write`, standing, a body that is not valid,
   * a path that is taken, a resource of another kind.
   */
  async function prepare(
    kind: "flow" | "script" | "table",
    path: string,
    makeBody: (now: Record<string, unknown> | null) => Record<string, unknown>,
    options: { create?: boolean | undefined; title?: string | undefined },
  ): Promise<Prepared> {
    // Whoever has the draft open sees that the assistant prepares a change to it (#276).
    await sayAssistantIn(kernel, caller, chat, workspace, path, "preparing");
    await devWorkspace(kernel.db, workspace);
    if (kind === "script") await mayWriteCode(kernel, caller, workspace);
    const { draft, resource } = await standing(kernel, workspace, path);
    if (options.create && (draft || resource)) {
      throw pathTaken(path, draft?.kind ?? resource?.kind ?? kind);
    }
    const there = draft?.kind ?? resource?.kind;
    if (there && there !== kind) {
      throw conflict(`${path} is a ${there}. A resource cannot change kind.`);
    }
    const now = draft
      ? draft.deleted
        ? null
        : (draft.body as Record<string, unknown>)
      : ((resource?.body as Record<string, unknown> | undefined) ?? null);
    const given = makeBody(now);
    await requireStanding(kernel, caller, workspace, [{ kind, path, body: given }]);
    const key = draft?.key ?? resource?.key ?? path;
    const checked = checkedDraftBody(
      kernel,
      workspace,
      { kind, schemaVersion: 1, path, body: given },
      key,
    );
    // In the order of what is there, so a change that only reorders it shows as none (#356).
    const body = now
      ? (followOrder(now, checked, kind === "flow") as Record<string, unknown>)
      : checked;

    const isNew = !draft && !resource;
    const source = (one: Record<string, unknown> | null) =>
      String(((one?.source ?? {}) as { code?: unknown }).code ?? "");
    const before = kind === "script" ? { file: "", content: source(now) } : fileOf(kind, path, now);
    const after =
      kind === "script" ? { file: "", content: source(body) } : fileOf(kind, path, body);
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
      link: editorLink(workspace, kind, path),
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
    } else if (isNew) {
      summary = `Save a draft of the ${kind} \`${path}\` (new). ${NOT_DEPLOYED}`;
    } else if (changed === 0 && proposal.parts.length === 0) {
      summary = `Save a draft of \`${path}\` as it is: nothing in it changes. ${NOT_DEPLOYED}`;
    } else {
      summary = `Save a draft of \`${path}\`: ${lines(changed)} changed. ${NOT_DEPLOYED}`;
    }
    return { kind, path, title: options.title, body, proposal, summary };
  }

  /**
   * Saves what was proposed, over the revision it read then; reports the editor's problems, what
   * a deploy would refuse, and where the draft is. Never deploys.
   */
  async function save(prepared: Prepared, proposal: DraftProposal | undefined): Promise<JSONValue> {
    // Saved over what the person saw on the card; without a card (nothing proposed), over what is there now.
    const base = proposal?.base ?? prepared.proposal.base;
    const saved = await saveDraftAs(kernel, caller, workspace, {
      kind: prepared.kind,
      schemaVersion: 1,
      path: prepared.path,
      body: prepared.body,
      ...(base.revision !== null ? { revision: base.revision } : {}),
      ...(base.create ? { create: true } : {}),
      ...(prepared.title !== undefined ? { title: prepared.title } : {}),
    });
    const problems =
      prepared.kind === "flow"
        ? await flowProblemsOf(kernel, workspace, saved.draft.body as Record<string, unknown>)
        : [];
    const at = { tenantId: workspace.tenantId, workspaceId: workspace.id };
    const preview = (await caller.allowed("deployment:read", at))
      ? await previewDrafts(kernel, caller, workspace, [prepared.path])
      : undefined;
    const step = problems.find((one) => one.node)?.node;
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
          : `Saved as a draft. Nothing is deployed: the person reviews, tests and deploys it in its editor.`,
      problems: problems.map((one) => ({
        message: one.message,
        ...(one.node ? { step: one.node } : {}),
      })),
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
      link: editorLink(workspace, prepared.kind, saved.draft.path, step),
      deployScreen: deployScreen(workspace),
      ...(saved.schemaTaskId
        ? {
            schemaTaskId: saved.schemaTaskId,
            schemas: "The script's input and output will be read from its code.",
          }
        : {}),
    } as JSONValue;
  }

  const PATH = { type: "string", pattern: PATH_PATTERN, maxLength: 255 };
  const TITLE = { type: "string", minLength: 1, maxLength: 200, description: "What people read." };
  const AGAIN =
    "If Do it answers that someone saved the draft since, read the draft again and offer to propose the change from the new version.";

  /**
   * What `changes` are applied to (#373): what is there now when proposing; at Do it, what the
   * card was proposed over, so the save is the change the person saw, and a draft saved since is
   * refused by its revision, as a whole body is.
   */
  const baseOf = (now: Record<string, unknown> | null, proposal: DraftProposal | undefined) =>
    proposal ? proposal.body.before : now;

  const flowOf = (input: Record<string, unknown>, proposal?: DraftProposal) =>
    prepare(
      "flow",
      String(input.path),
      // Which way it is drawn, where its steps are and what it says of itself stay as the
      // person left them, unless the change gives them.
      (now) =>
        bodyFrom(input, baseOf(now, proposal), "flow", (body) => ({
          ...(now?.direction !== undefined ? { direction: now.direction } : {}),
          ...(now?.layout !== undefined ? { layout: now.layout } : {}),
          ...(now?.description !== undefined ? { description: now.description } : {}),
          ...body,
        })),
      { create: input.create === true, title: input.title as string | undefined },
    );
  const scriptOf = (input: Record<string, unknown>) =>
    prepare(
      "script",
      String(input.path),
      (now) => ({
        ...(now ?? NEW_SCRIPT),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.input !== undefined ? { input: input.input } : {}),
        ...(input.output !== undefined ? { output: input.output } : {}),
        source: { language: "typescript", code: String(input.source) },
      }),
      { title: input.title as string | undefined },
    );
  const tableOf = (input: Record<string, unknown>, proposal?: DraftProposal) =>
    prepare(
      "table",
      String(input.name),
      (now) => bodyFrom(input, baseOf(now, proposal), "table", (body) => body),
      {},
    );

  const tool = (
    name: string,
    description: string,
    inputSchema: Record<string, unknown>,
    prepareOf: (input: Record<string, unknown>, proposal?: DraftProposal) => Promise<Prepared>,
    permission: string,
  ): AssistantTool => ({
    name,
    description,
    inputSchema,
    effect: "draft",
    permission,
    describe: async (input): Promise<Summary> => {
      const prepared = await prepareOf(input);
      return { summary: prepared.summary, diff: prepared.proposal as unknown as JSONValue };
    },
    call: async (input, options) => {
      const proposal = options?.proposal as DraftProposal | undefined;
      return save(await prepareOf(input, proposal), proposal);
    },
  });

  return [
    tool(
      "draft_flow",
      `Save a draft of a flow: the same draft the flow editor saves, checked by the same rules. It never deploys: the person reviews, tests and deploys it in the flow editor. \`body\` is the whole flow, \`nodes\` by step name and \`edges\`, as read_resource gives it: for a new flow (say \`create\`) or a rewrite; otherwise \`changes\`. Read the flow first when it exists. Unfinished steps are kept, and listed as problems. ${AGAIN}`,
      {
        type: "object",
        properties: {
          path: { ...PATH, description: "The flow's path, such as inventory/large-orders." },
          title: TITLE,
          body: {
            type: "object",
            description: "The flow's body: `nodes` by step name, and `edges`.",
            properties: { nodes: { type: "object" }, edges: { type: "array" } },
            required: ["nodes", "edges"],
          },
          changes: CHANGES_SCHEMA,
          create: {
            type: "boolean",
            description: "True for a new flow: a path that is taken is refused.",
          },
        },
        required: ["path"],
        additionalProperties: false,
      },
      flowOf,
      "resource:write",
    ),
    tool(
      "draft_script",
      `Save a draft of a script: its TypeScript source, as the script editor saves it, checked by the same rules. It never deploys. Its input and output are read from the code after saving. Read the script first when it exists. ${AGAIN}`,
      {
        type: "object",
        properties: {
          path: { ...PATH, description: "The script's path, such as inventory/quote." },
          title: TITLE,
          description: { type: "string", maxLength: 500 },
          source: {
            type: "string",
            minLength: 1,
            maxLength: 200_000,
            description: "The whole TypeScript source.",
          },
          input: {
            type: "object",
            description: "The input's JSON Schema, when the code does not export one.",
          },
          output: {
            type: "object",
            description: "The output's JSON Schema, when the code does not export one.",
          },
        },
        required: ["path", "source"],
        additionalProperties: false,
      },
      scriptOf,
      "code:write",
    ),
    tool(
      "draft_table",
      `Save a draft of a table's definition. Nothing reaches the database until someone deploys the draft from the Deploy screen. \`body\` is the whole definition (\`columns\` by name, and \`policy\`, \`indexes\` or \`description\` where it has them), as read_resource or describe_table gives it: a column left out is removed. Or give \`changes\` to part of it. ${AGAIN}`,
      {
        type: "object",
        properties: {
          name: { ...PATH, description: "The table's name, such as suppliers." },
          body: {
            type: "object",
            description: "The table's whole definition.",
            properties: { columns: { type: "object" } },
            required: ["columns"],
          },
          changes: {
            ...CHANGES_SCHEMA,
            description: `As draft_flow's changes, such as {"add":"columns.notes","value":{"type":"text"}}.`,
          },
        },
        required: ["name"],
        additionalProperties: false,
      },
      tableOf,
      "resource:write",
    ),
  ];
}
