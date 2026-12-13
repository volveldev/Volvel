import {
  Button,
  CodeField,
  checkValue,
  EmptyState,
  type JsonSchema,
  Kbd,
  MultiSelectField,
  Notice,
  Panel,
  SchemaForm,
  SelectField,
  type TabItem,
  Tabs,
  TextField,
} from "@volvel/ui";
import { Play } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type ApiError, api, useLoad } from "../api.ts";
import { failureText, takenText } from "../ask.tsx";
import { CodeEditor, type CodeEditorHandle, type Marker } from "../editor/CodeEditor.tsx";
import { CodeProblemList } from "../editor/CodeProblems.tsx";
import { plainEditorOnly } from "../editor/plain.ts";
import { inputErrors, withoutMasked } from "../InputDialog.tsx";
import { useEditedObject } from "../kit/current.ts";
import { DataTable } from "../kit/DataTable.tsx";
import { DeployMenu } from "../kit/DeployMenu.tsx";
import { DraftClash } from "../kit/DraftClash.tsx";
import { putDraft } from "../kit/draftApi.ts";
import { useDraftSave } from "../kit/draftSave.ts";
import { Elapsed } from "../kit/Elapsed.tsx";
import { ago } from "../kit/format.ts";
import { keysOf, useShortcut } from "../kit/keys.ts";
import { Loading } from "../kit/LoadState.tsx";
import { useWide } from "../kit/layout.tsx";
import { ProductionNotice } from "../kit/objects.tsx";
import { PageHeader } from "../kit/PageHeader.tsx";
import { DraftPresence } from "../kit/presence.tsx";
import { ApplyingNotice, useProposalApplier } from "../kit/proposals.tsx";
import { ReadOnlyBar, TakeOverBar } from "../kit/ReadOnlyBar.tsx";
import { RemoveDraftButton } from "../kit/RemoveDraftButton.tsx";
import { clearRecovery, useKeptCopy, useRecoveryCopy } from "../kit/recovery.ts";
import { SchemaReading } from "../kit/SchemaReading.tsx";
import { SplitPane } from "../kit/SplitPane.tsx";
import { DraftMark, type RunState, StatePill } from "../kit/status.tsx";
import { Page } from "../ListScreen.tsx";
import { usePreference } from "../prefs.ts";
import { Link, navigate, useNavigationGuard, useUrlParam } from "../router.tsx";
import { useTaskEnd } from "../tasks.ts";
import { STEP_ICONS } from "./builder/widgetIcons.ts";
import { LimitsFields, NO_USES, type Uses, useCodeChoices } from "./CodeSettings.tsx";
import { OfferButton } from "./OfferToAgent.tsx";
import { RepositorySource } from "./RepositorySource.tsx";
import {
  CodeBar,
  type DraftsChoice,
  EditorMenu,
  EditorState,
  KeptInputs,
  PathTitle,
  RunDraft,
  startTestRun,
  TestResult,
} from "./ScriptEditorParts.tsx";
import { draftChanges, draftWords } from "./scriptEditor.ts";
import { SCRIPT_STARTERS, untouchedStarter } from "./starters.ts";

const STARTER = `import { type ScriptContext, z } from "@volvel/sdk";

/** What it takes. Saving reads it, so a run's input is checked against it, and forms ask for it. */
export const input = z.object({
  name: z.string().describe("Who to greet"),
});

/** What runs. */
export default async function (given: z.infer<typeof input>, ctx: ScriptContext) {
  ctx.log.info("Started", { by: ctx.run.trigger.type });
  return { hello: given.name };
}
`;

const CONNECTOR_STARTER = `/**
 * Builds what a script is given for a connection of this kind: whatever the
 * outside system needs, as methods a script calls. \`config\` fits the schema
 * under Settings, and \`credential\` is the connection's secret, when it has one.
 */
export default (
  config: { baseUrl: string },
  credential: string | undefined,
  signal: AbortSignal,
) => ({
  async get(path: string): Promise<unknown> {
    const response = await fetch(new URL(path, config.baseUrl), {
      signal,
      headers: credential ? { authorization: \`Bearer \${credential}\` } : {},
    });
    if (!response.ok) throw new Error(\`GET \${path} answered \${response.status}.\`);
    return response.json();
  },
});

/**
 * Optional. What the Test button on a connection of this kind runs: reach the
 * outside system without doing anything with it, and say what was found.
 * Without it, Test only builds the client above.
 */
export async function test(
  config: { baseUrl: string },
  credential: string | undefined,
  signal: AbortSignal,
) {
  const response = await fetch(config.baseUrl, {
    method: "HEAD",
    signal,
    headers: credential ? { authorization: \`Bearer \${credential}\` } : {},
  });
  return { status: response.status };
}
`;

const WEBHOOK_SOURCE_STARTER = `import type { ScriptContext, WebhookRequest, WebhookSourceResult } from "@volvel/sdk";

/**
 * Handed each request to a webhook that names this source. What it returns
 * decides what starts: nothing, one run, or one for each of several inputs.
 */
export default async function (
  request: WebhookRequest,
  ctx: ScriptContext,
): Promise<WebhookSourceResult> {
  if (request.headers["x-example"] === undefined) {
    return { accept: false, reason: "The request has no x-example header." };
  }
  ctx.log.info("Let through");
  return { input: request.body };
}
`;

const POLL_SOURCE_STARTER = `import type { PollResult, PollTick, ScriptContext } from "@volvel/sdk";

/**
 * Run on each tick of a schedule that names this source. It gives back what
 * is new, and a cursor: where to pick up from next time.
 */
export default async function (
  tick: PollTick<number>,
  ctx: ScriptContext,
): Promise<PollResult<number>> {
  const from = tick.cursor ?? 0;
  ctx.log.info("Looking for what is new", { from });
  return { items: [], cursor: from };
}
`;

/** The kinds of resource that are code, each written in the same editor. */
export type CodeKind = "script" | "connector" | "trigger_source";

export interface ScriptBody {
  description?: string;
  /** A script's. */
  input?: unknown;
  output?: unknown;
  /** `code` when the input and output were read from the script's own exports. */
  schemaSource?: "code";
  timeoutSeconds?: number | undefined;
  /** A script's: the most memory a run may use, in MB. */
  memoryMb?: number | undefined;
  /** A script's: runs at once, or runs at once for each value found at `key` in the input. */
  concurrency?: number | { key: string; limit: number } | undefined;
  /** The worker pool it runs on. Without one, the default pool. */
  worker?: string | undefined;
  /** A script's: what to do when a run fails for the last time. */
  onFailure?: { script?: string; notify?: string } | undefined;
  retries?: { limit: number; delaySeconds: number; backoff: boolean };
  uses?: Uses;
  /** A connector's: what a connection's configuration must fit. */
  configSchema?: unknown;
  /** A script's: set, it is a step people pick in the flow editor, under this label. */
  node?: { label: string; icon?: string; category?: string; takes?: string[] };
  /** A trigger source's: whether it takes a webhook's requests or a schedule's ticks. */
  mode?: "webhook" | "poll";
  source?: { language: "typescript"; code: string };
  [more: string]: unknown;
}

const CODE_KINDS: Record<
  CodeKind,
  {
    noun: string;
    /** Where its list is, and where its editor is, under the workspace. */
    list: string;
    edit: string;
    example: string;
    /** The field of the body that holds the schema edited as JSON, and what it is called. */
    schema?: { field: "input" | "configSchema"; label: string; hint: string };
    fresh: () => ScriptBody;
  }
> = {
  script: {
    noun: "script",
    list: "scripts",
    edit: "scripts/edit",
    example: "orders/sync",
    schema: {
      field: "input",
      label: "Input schema, as JSON Schema",
      hint: "What the script takes. A run with input that does not match is refused.",
    },
    fresh: () => NEW_BODY,
  },
  connector: {
    noun: "connector",
    list: "extensions",
    edit: "extensions/connector/edit",
    example: "connectors/shop",
    schema: {
      field: "configSchema",
      label: "What a connection is set up with, as JSON Schema",
      hint: "The form for a connection of this kind is drawn from this. The secret is not part of it.",
    },
    fresh: () => ({
      description: "",
      configSchema: {
        type: "object",
        properties: { baseUrl: { type: "string", title: "Address", format: "uri" } },
        required: ["baseUrl"],
        additionalProperties: false,
      },
      source: { language: "typescript", code: CONNECTOR_STARTER },
    }),
  },
  trigger_source: {
    noun: "trigger source",
    list: "extensions",
    edit: "extensions/trigger_source/edit",
    example: "sources/payments",
    fresh: () => ({
      description: "",
      mode: "webhook",
      timeoutSeconds: 30,
      uses: NO_USES,
      source: { language: "typescript", code: WEBHOOK_SOURCE_STARTER },
    }),
  },
};
/** What a new script starts as; a script made from a flow's picker changes its input and code. */
export const NEW_BODY: ScriptBody = {
  description: "",
  input: { type: "object", properties: { name: { type: "string" } } },
  output: { type: "object" },
  timeoutSeconds: 60,
  retries: { limit: 0, delaySeconds: 30, backoff: true },
  uses: { connections: [], secrets: [], variables: [] },
  source: { language: "typescript", code: SCRIPT_STARTERS[0]?.code ?? STARTER },
};

/** What a save sends: the three things the editor holds. */
interface Unsaved {
  path: string;
  body: ScriptBody;
  schemaText: string;
}

interface DraftDetail {
  path: string;
  kind: string;
  revision: number;
  /** For a script: the task in which a worker reads its schemas from the code. */
  schemaTaskId?: string;
  change: "create" | "update" | "delete" | "take_over";
  deleted: boolean;
  body: ScriptBody;
  /** When it was last saved. */
  updatedAt?: string;
}
interface DraftRow extends Omit<DraftDetail, "body"> {
  updatedAt: string;
}

const PATH = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/;

/**
 * Code written in the console: its source, its settings, and for a script a
 * way to try it. Saving makes a draft. Nothing that runs changes until the
 * draft is deployed. A connector and a trigger source are written the same way.
 */
export function ScriptEditor({
  root,
  link,
  path: opened,
  editable,
  kind = "script",
}: {
  root: string;
  link: string;
  /** The resource to open, or nothing for a new one. */
  path: string | undefined;
  /** False in a production workspace, where code is only read. */
  editable: boolean;
  kind?: CodeKind;
}) {
  const about = CODE_KINDS[kind];
  // The palette's pin knows a script's page; an extension's code has none to lead to.
  useEditedObject("This script", root, "script", kind === "script" ? opened : undefined);
  const [path, setPath] = useState(opened ?? "");
  const [body, setBody] = useState<ScriptBody>();
  // One defined in code is read only until it is taken over (#679, the thin bar).
  const [tookOver, setTookOver] = useState(false);
  const [state, setState] = useState<"new" | "draft" | "deployed" | "repository" | "removed">(
    "new",
  );
  const [problem, setProblem] = useState<string>();
  const [pathTaken, setPathTaken] = useState<string>();
  const [fields, setFields] = useState<ApiError["fields"]>([]);
  const [busy, setBusy] = useState(false);
  // Bumped to read the resource again, as when a removal is taken back.
  const [again, setAgain] = useState(0);
  const [schemaText, setSchemaText] = useState("");
  // What is saved and what is on screen go through one hook: a save sends the newest text, and
  // what is typed while one is in flight is saved after it.
  const draft = useDraftSave<Unsaved, DraftDetail>({
    send: (snap, at) => {
      if (!PATH.test(snap.path)) {
        throw new Error(
          `Give the ${about.noun} a path: lowercase letters, digits, hyphens and underscores, in folders. For example ${about.example}.`,
        );
      }
      let schema: unknown;
      try {
        schema = about.schema ? JSON.parse(snap.schemaText) : undefined;
      } catch {
        throw new Error("The schema is not valid JSON.");
      }
      return putDraft<DraftDetail>(
        root,
        snap.path,
        {
          kind,
          schemaVersion: 1,
          // A schema read from the code is the code's: what was read is sent back as it is.
          body:
            about.schema && snap.body.schemaSource !== "code"
              ? { ...snap.body, [about.schema.field]: schema }
              : snap.body,
        },
        // A new one is a create: a path that is taken is refused, never overwritten.
        at ? { revision: at } : opened ? { first: true } : { create: true },
      );
    },
    applied: (saved, sent, current) => {
      // What the server sends back replaces the screen only if nothing was typed since.
      if (current) {
        draft.adopt({ ...sent, body: saved.body });
        setBody(saved.body);
      }
      setState("draft");
      setSavedAt(saved.updatedAt ?? new Date().toISOString());
      setReadingFailed(undefined);
      setReading(saved.schemaTaskId);
      clearRecovery(recoveryKey);
      if (!opened && savedAs.current !== sent.path) {
        savedAs.current = sent.path;
        navigate(`${link}/${about.edit}/${sent.path}`, { replace: true });
      }
    },
    failed: (error) => {
      const refused = takenText(error);
      if (refused) setPathTaken(refused);
      else setProblem(failureText(error));
      const placed = (error as ApiError).fields ?? [];
      setFields(placed);
      const issues = buildIssuesOf(error);
      setBuildIssues(issues);
      // A setting that was refused is shown where it is set, and code that does not build in Problems.
      if (placed.some((field) => field.path.startsWith("/body/"))) setPaneTab("settings");
      else if (issues.length > 0) setPaneTab("problems");
    },
  });
  const { dirty } = draft;
  // The input in the test tab, kept while the editor is open, and what was wrong with it.
  const [testInput, setTestInput] = useState<unknown>({});
  const [inputProblems, setInputProblems] = useState<Record<string, string>>({});
  const [testProblem, setTestProblem] = useState<string>();
  const [drafts, setDrafts] = useState<DraftsChoice>("own");
  const [testRun, setTestRun] = useState<string>();
  // The test tab holds the input above the result: a new run brings its result into view.
  const resultTop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (testRun) resultTop.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [testRun]);
  // The right panel's tab, and what the result shows, stay as chosen from one run to the next.
  const [keptTab, setPaneTab] = useKeptChoice("editor.pane", "test");
  const [resultView, setResultView] = useKeptChoice("editor.result", "returned");
  const [wrap, setWrap] = usePreference<boolean>("editor.wrap", false);
  const codeHandle = useRef<CodeEditorHandle | null>(null);
  // When the draft was last saved, for "Saved 2m ago" in the header.
  const [savedAt, setSavedAt] = useState<string>();
  // What is deployed at this path, to say the draft's changes: null when nothing is.
  const [deployed, setDeployed] = useState<{ version: number; body: ScriptBody } | null>();
  const [deploys, setDeploys] = useState(0);
  // Beside the code the right panel fills the height and its tab scrolls; under it, the page does.
  const wide = useWide(1024);
  const [markers, setMarkers] = useState<Marker[]>([]);
  const [buildIssues, setBuildIssues] = useState<{ file: string; line: number; message: string }[]>(
    [],
  );
  const [reveal, setReveal] = useState<{ line: number; column?: number; at: number }>();
  const [reading, setReading] = useState<string>();
  const [readingFailed, setReadingFailed] = useState<string>();
  const choices = useCodeChoices(root);
  const schemaReading = useTaskEnd(root, reading, (task) => {
    setReading(undefined);
    if (task.status === "failed") {
      setReadingFailed(task.error?.message ?? "The worker could not read it.");
      return;
    }
    // What the worker read is on the draft now, if nobody saved since.
    void api
      .get<DraftDetail>(`${root}/drafts/${path}`)
      .then((read) => {
        if (read.revision !== draft.known() || draft.isDirty()) return;
        setBody(read.body);
        setSchemaText(JSON.stringify(read.body.input ?? {}, null, 2));
      })
      .catch(() => {});
  });
  // The path this editor saved a new one as. Opening it again would reload what is already on screen.
  const savedAs = useRef<string>(undefined);
  // The icon and group of a step whose name was cleared to be typed again: the manifest wants a
  // name of at least one character, so the step is dropped while it is empty, and given back.
  const clearedStep = useRef<ScriptBody["node"]>(undefined);
  // Where the code lives in the editor, fixed for the editor's life, so a first save keeps its undo history.
  const [modelPath] = useState(() => `${about.list}/${kind}/${opened ?? "new"}.ts`);
  // The workspace's own names for the editor, so `ctx.table("orders")` completes and is checked.
  // The editor works without them, so a failure to read them is not shown.
  const [declarations, setDeclarations] = useState<string>();
  useEffect(() => {
    if (plainEditorOnly()) return;
    let live = true;
    api.text(`${root}/types.d.ts`).then(
      (text) => live && setDeclarations(text),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [root]);

  useEffect(() => {
    let current = true;
    const schemaOf = (next: ScriptBody) =>
      JSON.stringify((about.schema ? next[about.schema.field] : undefined) ?? {}, null, 2);
    const open = (next: ScriptBody, as: typeof state, at?: number) => {
      if (!current) return;
      setBody(next);
      setSchemaText(schemaOf(next));
      setState(as);
      draft.reset({ body: next, schemaText: schemaOf(next), path: opened ?? "" }, at);
    };
    if (!opened) {
      open(about.fresh(), "new");
      return;
    }
    if (opened === savedAs.current && again === 0) return;
    (async () => {
      try {
        const found = await api.get<DraftDetail>(`${root}/drafts/${opened}`);
        if (found.deleted) {
          // A draft that removes it holds no code: what is shown is what is deployed. Nothing is
          // saved from here, so a removal decided earlier is never undone by an autosave.
          const resource = await api.get<{ body: ScriptBody }>(`${root}/resources/${opened}`);
          open(resource.body, "removed", found.revision);
        } else {
          open(found.body, "draft", found.revision);
          if (current) setSavedAt(found.updatedAt);
        }
      } catch (error) {
        if ((error as ApiError).status !== 404) throw error;
        const resource = await api.get<{ ownership: string; body: ScriptBody }>(
          `${root}/resources/${opened}`,
        );
        open(resource.body, resource.ownership === "ui" ? "deployed" : "repository");
      }
    })().catch((error) => current && setProblem(failureText(error)));
    return () => {
      current = false;
    };
  }, [root, opened, about, draft.reset, again]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: read again after a deploy or a reload
  useEffect(() => {
    if (!opened) {
      setDeployed(null);
      return;
    }
    let live = true;
    api.get<{ version: number; body: ScriptBody }>(`${root}/resources/${opened}`).then(
      (found) =>
        live &&
        setDeployed(
          typeof found?.version === "number" ? { version: found.version, body: found.body } : null,
        ),
      (error) => live && setDeployed((error as ApiError).status === 404 ? null : undefined),
    );
    return () => {
      live = false;
    };
  }, [root, opened, again, deploys]);
  // The draft's changes to what is deployed, counted as the person sees them.
  const changes = useMemo(
    () => (body && deployed ? draftChanges(deployed.body, body) : undefined),
    [body, deployed],
  );
  // The runs of this script, for the Runs tab and its count.
  const runsUrl =
    kind === "script" && opened
      ? `${root}/runs?${new URLSearchParams({ script: opened, limit: "20" })}`
      : null;
  const runs = useLoad<{ items: ScriptRunRow[]; nextCursor: string | null }>(runsUrl);
  const reloadRuns = runs.reload;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new test run is a new row
  useEffect(() => {
    if (testRun) void reloadRuns();
  }, [testRun]);

  // ⌘S or Ctrl+S saves the draft, from anywhere on the page. It saves what was typed a moment
  // ago too: the text is read from the hook, not from the last render.
  const saveShortcut = useRef<() => void>(() => {});
  useShortcut("save", () => saveShortcut.current());
  // ⌘↵ or Ctrl+Enter runs the draft, from anywhere in the editor.
  const runShortcut = useRef<() => void>(() => {});
  useShortcut("run", () => runShortcut.current(), { enabled: kind === "script" });

  // Changes not saved are not lost by a click elsewhere, Back, or closing the tab.
  useNavigationGuard(
    dirty && editable,
    `Your changes to ${path || `this new ${about.noun}`} are not saved. Leave anyway?`,
  );
  // A draft saves itself a few seconds after the last change. Something new waits for
  // its first Save, so that a path half typed never becomes a draft of its own; until
  // then a copy is kept in this browser.
  // Opened from a failed run, as "Edit in dev": its input is carried into the test pane.
  const [fromRun] = useUrlParam("fromRun");
  // Opened from a flow's picker or a step: a way back to that flow, on that step.
  const [backTo] = useUrlParam("back");
  const [backStep] = useUrlParam("backStep");
  const [carried, setCarried] = useState<{
    workspace: string;
    version: number;
    run: string;
    masked: string[];
  }>();
  const [formKey, setFormKey] = useState(0);
  useEffect(() => {
    if (!fromRun || kind !== "script") return;
    const [workspaceId, runId] = fromRun.split(":");
    if (!workspaceId || !runId) return;
    const tenantRoot = root.split("/workspaces/")[0] as string;
    let live = true;
    Promise.all([
      api.get<{ input: unknown; bundleVersion: number }>(
        `${tenantRoot}/workspaces/${workspaceId}/runs/${runId}`,
      ),
      api.get<{ name: string }>(`${tenantRoot}/workspaces/${workspaceId}`),
    ]).then(
      ([run, workspace]) => {
        if (!live) return;
        const { value, masked } = withoutMasked(run.input);
        setTestInput(value);
        setFormKey((n) => n + 1);
        setCarried({
          workspace: workspace.name,
          version: run.bundleVersion,
          run: `${tenantRoot.replace(/^\/tenants\//, "/t/")}/workspaces/${workspaceId}/runs/${runId}`,
          masked,
        });
      },
      (error) => live && setProblem(failureText(error)),
    );
    return () => {
      live = false;
    };
  }, [fromRun, kind, root]);
  const recoveryKey = `${root}:${kind}`;
  const { kept, drop, taken } = useKeptCopy<{ path: string; body: ScriptBody; schemaText: string }>(
    recoveryKey,
    !opened,
  );
  useRecoveryCopy(recoveryKey, { path, body, schemaText }, state === "new" && dirty);
  const working = busy || draft.saving;
  const autosave = useRef<() => Promise<boolean>>(async () => false);
  const failedFor = useRef<unknown>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change starts the wait again
  useEffect(() => {
    if (!dirty || working || !editable || (state !== "draft" && state !== "deployed")) return;
    // One that failed is tried again once something changes, not in a loop.
    if (failedFor.current === body) return;
    const timer = setTimeout(async () => {
      if (!(await autosave.current())) failedFor.current = body;
    }, 3000);
    return () => clearTimeout(timer);
  }, [dirty, working, editable, state, body, schemaText]);

  // The assistant's proposals for this script's draft land here while it is open (decision 0010, 3).
  const { applying } = useProposalApplier({
    kind: "script",
    path: kind === "script" ? opened : undefined,
    read: () => {
      const now = draft.value()?.body ?? body;
      if (!now) return {};
      // The schema on screen is the person's text when it reads as JSON, as a save sends it.
      let schema: unknown;
      try {
        schema = about.schema ? JSON.parse(draft.value()?.schemaText ?? schemaText) : undefined;
      } catch {
        schema = undefined;
      }
      return (
        about.schema && schema !== undefined && now.schemaSource !== "code"
          ? { ...now, [about.schema.field]: schema }
          : { ...now }
      ) as Record<string, unknown>;
    },
    write: (merged) => {
      // The whole body, so a part the proposal removed is gone; the editor's value follows `body`.
      const next = merged as ScriptBody;
      const now = draft.value();
      const text = JSON.stringify(
        (about.schema ? next[about.schema.field] : undefined) ?? {},
        null,
        2,
      );
      setBody(next);
      setSchemaText(text);
      draft.edit({ path: now?.path ?? path, schemaText: text, body: next });
    },
    readOnly:
      !editable ||
      (state === "repository" && (!body?.source || !tookOver)) ||
      (opened ?? "").startsWith("core/") ||
      state === "removed",
  });

  if (problem && !body) return <Notice tone="danger">{problem}</Notice>;
  if (!body) return <Loading />;

  const fromRepository = state === "repository" && !body.source;
  /** A step that comes with the platform. It is the platform's to change. */
  const core = (opened ?? "").startsWith("core/");
  const removed = state === "removed";
  const heldByCode = state === "repository" && !fromRepository && !tookOver;
  const readOnly = !editable || fromRepository || core || removed || heldByCode;
  const change = (next: Partial<ScriptBody>) => {
    // On top of the newest, not of this render's: two changes before a render both stay.
    const now = draft.value();
    const merged = { ...(now?.body ?? body), ...next };
    setBody(merged);
    draft.edit({
      path: now?.path ?? path,
      schemaText: now?.schemaText ?? schemaText,
      body: merged,
    });
  };
  /** Sets what a failing run does, and drops `onFailure` when nothing is left in it. */
  const changeFailure = (next: { script?: string | undefined; notify?: string | undefined }) => {
    const now = draft.value();
    const merged = { ...((now?.body ?? body).onFailure ?? {}), ...next };
    const kept = Object.fromEntries(Object.entries(merged).filter(([, value]) => value));
    change({ onFailure: Object.keys(kept).length > 0 ? kept : undefined });
  };
  /** Sets or, given nothing, clears the script's place among the flow editor's steps. */
  const changeNode = (node: ScriptBody["node"]) => {
    const now = draft.value();
    const { node: _was, ...rest } = now?.body ?? body;
    const merged: ScriptBody = node ? { ...rest, node } : rest;
    setBody(merged);
    draft.edit({
      path: now?.path ?? path,
      schemaText: now?.schemaText ?? schemaText,
      body: merged,
    });
  };
  const changePath = (next: string) => {
    setPath(next);
    const now = draft.value();
    draft.edit({ body: now?.body ?? body, schemaText: now?.schemaText ?? schemaText, path: next });
  };
  const changeSchema = (text: string) => {
    setSchemaText(text);
    const now = draft.value();
    draft.edit({ body: now?.body ?? body, path: now?.path ?? path, schemaText: text });
  };
  const fieldError = (pointer: string) =>
    fields.find((field) => field.path.startsWith(pointer))?.message;

  const save = async (): Promise<boolean> => {
    setProblem(undefined);
    setPathTaken(undefined);
    setFields([]);
    return draft.save(state === "new");
  };

  autosave.current = save;
  saveShortcut.current =
    readOnly || busy || (!draft.isDirty() && state !== "new") ? () => {} : () => void save();

  /** The schema the input form is drawn from: the one read from the code, or the one written. */
  const inputSchema = (() => {
    if (body.schemaSource === "code") return body.input as Record<string, unknown> | undefined;
    try {
      return JSON.parse(schemaText) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  })();
  const drawnSchema: JsonSchema =
    inputSchema && Object.keys(inputSchema).length > 0 ? (inputSchema as JsonSchema) : {};

  /**
   * Runs the draft with the input in the test tab: checked against the schema first, and the draft
   * saved first. The header's Run draft, the test tab's and ⌘↵ all come here.
   */
  const runDraft = async () => {
    if (readOnly || kind !== "script" || busy) return;
    setTestProblem(undefined);
    setInputProblems({});
    let input = testInput;
    if (!isPlainValue(input)) {
      setPaneTab("test");
      setTestProblem("The input is not valid JSON.");
      return;
    }
    if (input === undefined && (drawnSchema.type === "object" || !inputSchema)) input = {};
    const wrong = Object.keys(drawnSchema).length > 0 ? checkValue(drawnSchema, input) : {};
    if (Object.keys(wrong).length > 0) {
      setInputProblems(wrong);
      setPaneTab("test");
      setTestProblem("Some of the input is not what it takes. See the fields.");
      return;
    }
    if ((dirty || state === "new") && !(await save())) return;
    setBusy(true);
    try {
      const started = await startTestRun(root, draft.value()?.path ?? path, input, drafts);
      setBuildIssues([]);
      setTestRun(started.runId);
      setPaneTab("test");
    } catch (error) {
      const issues = buildIssuesOf(error);
      if (issues.length > 0) {
        setBuildIssues(issues);
        setPaneTab("problems");
      } else {
        const placed = inputErrors(error);
        setInputProblems(placed);
        setTestProblem(
          Object.keys(placed).length > 0
            ? "Some of the input is not what it takes. See the fields."
            : failureText(error),
        );
        setPaneTab("test");
      }
    } finally {
      setBusy(false);
    }
  };
  runShortcut.current = readOnly ? () => {} : () => void runDraft();

  const settings = (
    <div className="flex flex-col gap-3">
      <TextField
        name="description"
        label="What it does"
        value={body.description ?? ""}
        required={false}
        disabled={readOnly}
        onChange={(description) => change({ description })}
      />
      {kind === "trigger_source" ? (
        <SelectField
          name="mode"
          label="It is handed"
          value={body.mode ?? "webhook"}
          disabled={readOnly}
          options={[
            { value: "webhook", label: "Each request to a webhook" },
            { value: "poll", label: "Each tick of a schedule" },
          ]}
          hint="A webhook or a schedule names the source, and must be of the kind it takes."
          onChange={(mode) => {
            // A source nobody has written in yet gets the starting point for what it now takes.
            const code = body.source?.code;
            const untouched = code === WEBHOOK_SOURCE_STARTER || code === POLL_SOURCE_STARTER;
            change({
              mode: mode === "poll" ? "poll" : "webhook",
              ...(untouched
                ? {
                    source: {
                      language: "typescript",
                      code: mode === "poll" ? POLL_SOURCE_STARTER : WEBHOOK_SOURCE_STARTER,
                    },
                  }
                : {}),
            });
          }}
        />
      ) : null}
      <LimitsFields
        kind={kind}
        noun={about.noun}
        body={body}
        change={change}
        changeFailure={changeFailure}
        readOnly={readOnly}
        fieldError={fieldError}
        choices={choices}
      />
      {kind === "script" ? (
        <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
          <legend className="mb-1 text-body-sm font-medium">Use as a flow step</legend>
          <TextField
            name="stepLabel"
            label="Step name"
            value={body.node?.label ?? ""}
            required={false}
            maxLength={60}
            disabled={readOnly}
            hint="Give the script a name and it joins the flow editor's steps under it. Leave it empty to keep the script out of them."
            onChange={(label) => {
              if (label === "") {
                clearedStep.current = body.node ?? clearedStep.current;
                return changeNode(undefined);
              }
              changeNode({ ...(body.node ?? clearedStep.current), label });
            }}
          />
          {body.node ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <SelectField
                  name="stepIcon"
                  label="Icon"
                  value={body.node.icon ?? ""}
                  disabled={readOnly}
                  options={[{ value: "", label: "None" }, ...STEP_ICONS]}
                  onChange={(icon) => {
                    const { icon: _gone, ...rest } = body.node as NonNullable<ScriptBody["node"]>;
                    changeNode(icon === "" ? rest : { ...rest, icon });
                  }}
                />
                <TextField
                  name="stepCategory"
                  label="Group"
                  value={body.node.category ?? ""}
                  placeholder="This workspace's"
                  required={false}
                  maxLength={40}
                  disabled={readOnly}
                  hint="The heading it is listed under."
                  onChange={(category) => {
                    const { category: _gone, ...rest } = body.node as NonNullable<
                      ScriptBody["node"]
                    >;
                    changeNode(category === "" ? rest : { ...rest, category });
                  }}
                />
              </div>
              <MultiSelectField
                label="A step may hand it"
                options={[
                  { value: "connection", label: "A connection" },
                  { value: "table", label: "A table" },
                  { value: "event", label: "An event" },
                ]}
                value={body.node.takes ?? []}
                disabled={readOnly}
                placeholder="None"
                hint="What a flow may give the script that it does not name itself."
                onChange={(takes) => {
                  const { takes: _gone, ...rest } = body.node as NonNullable<ScriptBody["node"]>;
                  changeNode(takes.length === 0 ? rest : { ...rest, takes });
                }}
              />
            </>
          ) : null}
        </fieldset>
      ) : null}
      {kind === "script" && body.schemaSource === "code" ? (
        <div className="flex flex-col gap-1">
          <CodeField
            name="schema"
            label="Input schema, read from your code"
            language="json"
            value={JSON.stringify(body.input ?? {}, null, 2)}
            rows={7}
            readOnly
            hint="From the input export in the code. Change it there, and save."
          />
        </div>
      ) : about.schema ? (
        <CodeField
          name="schema"
          label={about.schema.label}
          language="json"
          value={schemaText}
          rows={kind === "connector" ? 14 : 7}
          disabled={readOnly}
          hint={
            kind === "script"
              ? `${about.schema.hint} Export an input schema made with z from the code, and it is read from there instead.`
              : about.schema.hint
          }
          error={fieldError(`/body/${about.schema.field}`)}
          onChange={changeSchema}
        />
      ) : null}
      {kind === "script" ? (
        <SchemaReading
          waiting={schemaReading.waiting}
          slow={schemaReading.slow}
          failed={readingFailed}
        />
      ) : null}
      {kind === "trigger_source" ? (
        <p className="m-0 text-body-sm text-ink-muted">
          Nobody starts a trigger source by hand. To try it, deploy it and name it in a webhook or a
          schedule.
        </p>
      ) : null}
      {kind === "connector" ? (
        <p className="m-0 text-body-sm text-ink-muted">
          A connection names this connector by its path. To try it, deploy it and set up a
          connection of this kind: Test on the connection runs the code's <code>test</code> export,
          or only builds its client when there is none.
        </p>
      ) : null}
    </div>
  );

  const testTab = (
    <div className="flex flex-col gap-4">
      {readOnly ? (
        <p className="m-0 text-ink-muted">
          This script is not run from here. Run it from{" "}
          <Link to={`${link}/scripts/${path}`}>its page</Link>, or edit it in the dev workspace.
        </p>
      ) : (
        <>
          <section aria-label="Input" className="flex flex-col gap-2">
            <h3 className="m-0 text-label text-ink-subtle uppercase">Input</h3>
            {testProblem ? <Notice tone="danger">{testProblem}</Notice> : null}
            {/* The Fields / JSON switch is as wide as its words, not the panel. */}
            <div className="min-w-0 [&>div>fieldset]:self-start">
              <SchemaForm
                // Drawn again when the schema changes, or an input is put in it, from the last input.
                key={`${JSON.stringify(inputSchema ?? null)}:${formKey}`}
                schema={drawnSchema}
                value={testInput}
                errors={inputProblems}
                onChange={(next) => {
                  setTestInput(next);
                  setInputProblems({});
                }}
              />
            </div>
            <span className="flex flex-wrap items-center gap-x-1 text-meta text-ink-muted">
              {body.schemaSource === "code"
                ? "The fields come from the input the code exports."
                : Object.keys(drawnSchema).length > 0
                  ? "The fields come from the input schema in Settings."
                  : "The code says nothing of its input, so it is given as JSON."}
              <KeptInputs
                root={root}
                path={path || "new"}
                current={() => (isPlainValue(testInput) ? (testInput ?? {}) : {})}
                onChoose={(input) => {
                  setTestInput(input);
                  setInputProblems({});
                  setFormKey((n) => n + 1);
                }}
              />
            </span>
          </section>
          <RunDraft
            busy={working}
            drafts={drafts}
            onDrafts={setDrafts}
            onRun={() => void runDraft()}
          />
          <div ref={resultTop} className="scroll-mt-2 border-line border-t pt-3">
            {testRun ? (
              <TestResult
                key={testRun}
                root={root}
                link={link}
                runId={testRun}
                view={resultView === "log" ? "log" : "returned"}
                onView={setResultView}
                onLocation={(at) => setReveal({ line: at.line, column: at.column, at: Date.now() })}
              />
            ) : (
              <p className="m-0 text-meta text-ink-muted">
                Run the draft to see what it returns, and its log, here.
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );

  // The server names a build error by the file the code is in: `<path>.<kind>.ts`.
  const ownIssues = buildIssues.filter((issue) => issue.file === `${path}.${kind}.ts`);
  const problemCount =
    markers.filter((marker) => marker.severity === "error").length + ownIssues.length;
  const codeArea = fromRepository ? (
    <RepositorySource root={root} path={path} />
  ) : (
    <div className="flex h-[60dvh] min-h-[20rem] flex-col overflow-hidden rounded-control border border-line lg:h-full lg:min-h-0">
      <CodeBar wrap={wrap} onWrap={setWrap} onFind={() => codeHandle.current?.find()} />
      <div className="relative min-h-0 flex-1 [&_[data-well]]:rounded-none [&_[data-well]]:border-0">
        <ApplyingNotice applying={applying} />
        <CodeEditor
          label={`Source of ${path || `the new ${about.noun}`}`}
          path={modelPath}
          language="typescript"
          declarations={declarations}
          value={body.source?.code ?? ""}
          readOnly={readOnly}
          height="100%"
          wrap={wrap}
          handle={codeHandle}
          onRun={kind === "script" ? () => runShortcut.current() : undefined}
          onSave={readOnly ? undefined : () => saveShortcut.current()}
          onMarkers={setMarkers}
          reveal={reveal}
          onChange={(code) => {
            if (code === body.source?.code) return;
            change({ source: { language: "typescript", code } });
          }}
        />
      </div>
    </div>
  );

  const tabs: TabItem[] = [
    ...(kind === "script" ? [{ id: "test", label: "Test", content: testTab }] : []),
    { id: "settings", label: "Settings", content: settings },
    ...(fromRepository
      ? []
      : [
          {
            id: "problems",
            label: "Problems",
            ...(problemCount > 0 ? { count: problemCount } : {}),
            content: (
              <CodeProblemList
                markers={markers}
                build={ownIssues}
                onShow={(line, column) => setReveal({ line, column, at: Date.now() })}
              />
            ),
          },
        ]),
    ...(kind === "script"
      ? [
          {
            id: "runs",
            label: "Runs",
            // A list that goes on past its first page says so: never fewer runs than there are.
            ...(runs.data
              ? runs.data.nextCursor
                ? { note: `${runs.data.items.length}+` }
                : { count: runs.data.items.length }
              : {}),
            content: opened ? (
              <RecentRuns root={root} link={link} path={opened} />
            ) : (
              <p className="m-0 text-ink-muted">A script that is saved lists its runs here.</p>
            ),
          },
        ]
      : []),
  ];
  const paneTab = tabs.some((tab) => tab.id === keptTab)
    ? keptTab
    : keptTab === "result" && kind === "script"
      ? "test"
      : (tabs[0]?.id as string);

  const deployedVersion = deployed ? deployed.version : undefined;
  const draftSaid =
    state === "draft" || state === "new"
      ? state === "new"
        ? undefined
        : { ...draftWords(changes), never: deployed === null }
      : undefined;

  return (
    <section className="flex flex-col gap-3">
      {backTo ? (
        <Link
          to={`${link}/flows/edit/${backTo}${backStep ? `?step=${encodeURIComponent(backStep)}` : ""}`}
          className="w-fit text-meta"
        >
          ← Back to the flow {backTo}
        </Link>
      ) : null}
      <PageHeader
        compact
        mono={Boolean(opened)}
        title={opened ? <PathTitle path={path} /> : `New ${about.noun}`}
        state={
          removed ? (
            <DraftMark draft="removed" />
          ) : state === "repository" ? (
            <StatePill state="repository" />
          ) : (
            <EditorState
              deployed={Boolean(deployed)}
              draft={draftSaid}
              saving={draft.saving}
              dirty={dirty && editable}
              savedAt={state === "draft" ? savedAt : undefined}
            >
              <DraftPresence root={root} path={opened} editing={!readOnly} noun={about.noun} />
            </EditorState>
          )
        }
        actions={
          <>
            {/* Read only, something deployed can still be given to an agent. */}
            {readOnly && kind === "script" && opened ? (
              <OfferButton
                root={root}
                kind="script"
                path={opened}
                deployed={state === "deployed" || state === "repository"}
              />
            ) : null}
            {removed && editable && opened ? (
              <RemoveDraftButton
                root={root}
                kind={kind}
                path={opened}
                noun={about.noun}
                state="removed"
                disabled={working}
                onDone={() => setAgain((n) => n + 1)}
              />
            ) : null}
            {readOnly ? null : (
              <div className="flex items-center gap-2">
                {opened && state !== "new" ? (
                  <EditorMenu
                    root={root}
                    link={link}
                    kind={kind}
                    noun={about.noun}
                    path={opened}
                    state={
                      state === "repository"
                        ? "repository"
                        : state === "draft"
                          ? "draft"
                          : "deployed"
                    }
                    deployedVersion={deployedVersion}
                    dirty={dirty}
                    busy={working}
                    onRenamed={(next) => {
                      if (next !== opened) navigate(`${link}/${about.edit}/${next}`);
                      else setState("draft");
                    }}
                    onRemoved={(did) =>
                      navigate(`${link}/${did === "discarded" ? about.list : "changes"}`)
                    }
                  />
                ) : null}
                {kind === "script" ? (
                  <Button
                    loading={working}
                    aria-keyshortcuts="Control+Enter Meta+Enter"
                    tooltip={`Run draft (${keysOf("run")})`}
                    onClick={() => void runDraft()}
                  >
                    <Play aria-hidden="true" size={14} /> Run draft{" "}
                    <span aria-hidden="true" className="hidden md:inline">
                      <Kbd>{keysOf("run")}</Kbd>
                    </span>
                  </Button>
                ) : null}
                {state === "new" ? (
                  <Button variant="primary" loading={working} onClick={save}>
                    Save draft
                  </Button>
                ) : state === "draft" && opened ? (
                  <DeployMenu
                    root={root}
                    link={link}
                    path={opened}
                    primary
                    disabled={working || dirty}
                    onDeployed={() => {
                      setState("deployed");
                      draft.know(undefined);
                      setDeploys((n) => n + 1);
                    }}
                  />
                ) : null}
              </div>
            )}
          </>
        }
        after={
          opened ? undefined : (
            <div className="flex flex-col gap-3">
              <div className="w-72">
                <TextField
                  name="path"
                  label="Path"
                  value={path}
                  placeholder={about.example}
                  hint="Its name in this workspace. It can be renamed later, and stays the same resource."
                  {...(pathTaken ? { error: pathTaken } : {})}
                  onChange={(value) => {
                    setPathTaken(undefined);
                    changePath(value);
                  }}
                />
              </div>
              {kind === "script" ? (
                <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
                  <legend className="mb-1 text-body-sm font-medium">Start from</legend>
                  <div className="flex flex-wrap gap-2">
                    {SCRIPT_STARTERS.map((starter) => {
                      const chosen = body?.source?.code === starter.code;
                      return (
                        <button
                          key={starter.id}
                          type="button"
                          aria-pressed={chosen}
                          disabled={!untouchedStarter(body?.source?.code) && !chosen}
                          onClick={() =>
                            change({
                              input: starter.input,
                              source: { language: "typescript", code: starter.code },
                            })
                          }
                          className={`flex max-w-64 flex-col items-start gap-0.5 rounded-control border px-3 py-2 text-left disabled:opacity-50 ${
                            chosen
                              ? "border-action bg-selected"
                              : "border-line-control hover:bg-sunken"
                          }`}
                        >
                          <span className="font-medium">{starter.label}</span>
                          <span className="text-meta text-ink-muted">{starter.about}</span>
                        </button>
                      );
                    })}
                  </div>
                  {untouchedStarter(body?.source?.code) ? null : (
                    <span className="text-meta text-ink-muted">
                      The code has been changed, so starting again from another is off.
                    </span>
                  )}
                </fieldset>
              ) : null}
            </div>
          )
        }
      />
      {removed ? (
        <Notice tone="attention">
          This {about.noun} is removed in your drafts. Nothing changes until that draft is deployed.
          The code shown is what is deployed now. Keep this {about.noun} to take the removal back.
        </Notice>
      ) : core ? (
        <Notice tone="plain">
          This step comes with Volvel, and is added to the workspace because a flow uses it. It can
          be read here and not changed. To do something else, write a script of your own and give it
          a label, and it joins the flow editor's steps.
        </Notice>
      ) : !editable ? (
        <ProductionNotice
          root={root}
          noun={`${about.noun.charAt(0).toUpperCase()}${about.noun.slice(1)}`}
          edit={opened ? `${about.edit}/${opened}` : undefined}
        />
      ) : fromRepository ? (
        // Its code leans on the rest of the repository's, so it cannot be taken over: a new one
        // made here at the same path takes its place once deployed.
        <ReadOnlyBar>
          Read-only. The repository owns this {about.noun}, and its code leans on the rest of the
          repository's; change it there, or make a new {about.noun} here at the same path to replace
          it.
        </ReadOnlyBar>
      ) : heldByCode ? (
        <TakeOverBar
          noun={about.noun}
          name={opened ?? about.noun}
          how="code"
          onTakeOver={() => setTookOver(true)}
        />
      ) : null}
      {draft.clashed ? (
        <DraftClash
          what={about.noun}
          mine={() => draft.value()?.body.source?.code}
          onTake={() => setAgain((n) => n + 1)}
        />
      ) : null}
      {kept && state === "new" && !dirty ? (
        <Notice
          tone="attention"
          action={
            <span className="flex gap-2">
              <Button
                size="small"
                onClick={() => {
                  setPath(kept.path);
                  setBody(kept.body);
                  setSchemaText(kept.schemaText);
                  draft.edit({ path: kept.path, body: kept.body, schemaText: kept.schemaText });
                  taken();
                }}
              >
                Restore it
              </Button>
              <Button size="small" variant="quiet" onClick={drop}>
                Discard changes
              </Button>
            </span>
          }
        >
          A new {about.noun}
          {kept.path ? ` (${kept.path})` : ""} that was not saved is kept in this browser.
        </Notice>
      ) : null}
      {problem ? <Notice tone="danger">{problem}</Notice> : null}
      {carried ? (
        <Notice tone="attention">
          The input of <Link to={carried.run}>the run in {carried.workspace}</Link> is in the test
          pane
          {carried.masked.length > 0
            ? ` (masked when shown, enter again: ${carried.masked.join(", ")})`
            : ""}
          . You are editing the draft here; {carried.workspace} runs version {carried.version}.{" "}
          <Link to={`${link}/release`}>See what would change</Link>
        </Notice>
      ) : null}
      <SplitPane
        id="script-editor"
        label="Resize the code and the right panel"
        initial={62}
        minFirst={320}
        minSecond={340}
        className="lg:h-[calc(100dvh-8.5rem)] lg:min-h-[30rem]"
        first={codeArea}
        second={
          <Panel
            aria-label={kind === "script" ? "Test pane" : "Settings and problems"}
            className={`flex min-w-0 flex-col p-0 [&_[role=tablist]]:px-2 ${wide ? "min-h-0 flex-1" : ""}`}
          >
            <Tabs
              label={`What to do with this ${about.noun}`}
              value={paneTab}
              onChange={setPaneTab}
              fill={wide}
              tabs={tabs.map((tab) => ({
                ...tab,
                content: <div className="p-4">{tab.content}</div>,
              }))}
            />
          </Panel>
        }
      />
    </section>
  );
}

/**
 * Whether a value from the input form can be sent: the form gives back something else for JSON
 * that does not read.
 */
function isPlainValue(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return true;
  const kind = Object.getPrototypeOf(value);
  return kind === Object.prototype || kind === null;
}

/** A choice kept with the member's settings, such as which tab of the test pane was last open. */
function useKeptChoice(key: string, fallback: string): [string, (value: string) => void] {
  const [value, keep] = usePreference<string>(key, fallback);
  return [value, (next: string) => keep(next)];
}

/** Build errors the server named by file and line, from a refused save or test run. */
function buildIssuesOf(error: unknown): { file: string; line: number; message: string }[] {
  return ((error as ApiError).fields ?? []).flatMap((field) => {
    const found = /^(.+\.ts):(\d+)$/.exec(field.path);
    return found
      ? [{ file: found[1] as string, line: Number(found[2]), message: field.message }]
      : [];
  });
}

interface ScriptRunRow {
  id: string;
  state: RunState;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  trigger: { type: string; draft?: boolean };
}

/** The latest runs of this script, tests and real ones together. */
export function RecentRuns({ root, link, path }: { root: string; link: string; path: string }) {
  const runs = useLoad<{ items: ScriptRunRow[] }>(
    `${root}/runs?${new URLSearchParams({ script: path, limit: "20" })}`,
  );
  return (
    <DataTable<ScriptRunRow>
      variant="inset"
      label={`Runs of ${path}`}
      rows={runs.data?.items}
      rowKey={(run) => run.id}
      error={runs.error}
      onRetry={runs.reload}
      onOpen={(run) => navigate(`${link}/runs/${run.id}`)}
      href={(run) => `${link}/runs/${run.id}`}
      empty={{ title: "No runs yet" }}
      columns={[
        { header: "State", cell: (run) => <StatePill state={run.state} /> },
        {
          header: "Started",
          cell: (run) => (
            <span className="text-ink-muted">
              {ago(run.startedAt ?? run.createdAt)}
              {run.trigger.draft ? " · test" : ""}
            </span>
          ),
        },
        {
          header: "Took",
          align: "end",
          cell: (run) => (
            <Elapsed from={run.startedAt} to={run.finishedAt} className="text-ink-muted" />
          ),
        },
      ]}
    />
  );
}

interface ExtensionRow {
  path: string;
  kind: CodeKind;
  description: string;
  detail: string;
  state: "deployed" | "draft" | "repository";
}

/** What kind of extension it is, in a word or a few. */
function extensionDetail(kind: "connector" | "trigger_source", mode: string | undefined): string {
  return kind === "connector"
    ? "Connector"
    : `Trigger source for ${mode === "poll" ? "a schedule" : "a webhook"}`;
}

/**
 * A row's text. A draft's is read from the draft itself: what is deployed under the
 * same path may be older, or absent, and says nothing of what a draft is now.
 */
function DraftText({
  root,
  row,
  part,
}: {
  root: string;
  row: ExtensionRow;
  part: "detail" | "description";
}) {
  const draft = useLoad<DraftDetail>(row.state === "draft" ? `${root}/drafts/${row.path}` : null);
  const body = row.state === "draft" ? draft.data?.body : undefined;
  if (!body) return <>{row[part]}</>;
  return (
    <>
      {part === "detail"
        ? extensionDetail(row.kind as "connector" | "trigger_source", body.mode)
        : (body.description ?? "")}
    </>
  );
}

/**
 * The workspace's own connectors and trigger sources: the code that lets
 * connections and triggers reach outside systems the platform does not know.
 */
export function Extensions({
  root,
  link,
  editable,
}: {
  root: string;
  link: string;
  /** Whether code can be written here: true in a dev workspace. */
  editable: boolean;
}) {
  const resources = useLoad<{
    items: {
      path: string;
      kind: string;
      ownership: "code" | "ui";
      body: { description?: string; mode?: string };
    }[];
  }>(`${root}/resources`);
  const drafts = useLoad<{ items: DraftRow[] }>(`${root}/drafts`);
  const isExtension = (kind: string): kind is "connector" | "trigger_source" =>
    kind === "connector" || kind === "trigger_source";
  const rows = new Map<string, ExtensionRow>();
  for (const one of resources.data?.items ?? []) {
    if (!isExtension(one.kind)) continue;
    rows.set(one.path, {
      path: one.path,
      kind: one.kind,
      description: one.body.description ?? "",
      detail: extensionDetail(one.kind, one.body.mode),
      state: one.ownership === "ui" ? "deployed" : "repository",
    });
  }
  for (const draft of drafts.data?.items ?? []) {
    if (!isExtension(draft.kind) || draft.deleted) continue;
    const known = rows.get(draft.path);
    rows.set(draft.path, {
      path: draft.path,
      kind: draft.kind,
      description: known?.description ?? "",
      detail: known?.detail ?? (draft.kind === "connector" ? "Connector" : "Trigger source"),
      state: "draft",
    });
  }
  const error = resources.error ?? drafts.error;
  return (
    <Page
      title="Extensions"
      description="Connectors and trigger sources of this workspace's own. A connector says how a kind of connection reaches an outside system. A trigger source stands between the outside and what a trigger starts."
      action={
        editable ? (
          <span className="flex gap-2">
            <Button onClick={() => navigate(`${link}/extensions/trigger_source/new`)}>
              New trigger source
            </Button>
            <Button variant="primary" onClick={() => navigate(`${link}/extensions/connector/new`)}>
              New connector
            </Button>
          </span>
        ) : undefined
      }
    >
      {error ? <Notice tone="danger">{error.message}</Notice> : null}
      {resources.data && drafts.data ? (
        <DataTable
          variant="static"
          framed
          label="Extensions"
          rows={[...rows.values()].sort((a, b) => a.path.localeCompare(b.path))}
          rowKey={(row) => row.path}
          empty={
            <EmptyState title="No extensions yet">
              HTTP and mail connections need none. Write a connector when an outside system wants
              more than an address and a key, and a trigger source when a sender signs its requests
              in a way of its own, or has to be asked what is new.
            </EmptyState>
          }
          columns={[
            {
              header: "Extension",
              cell: (row) => (
                <Link
                  to={`${link}/${CODE_KINDS[row.kind].edit}/${row.path}`}
                  className="font-mono text-code text-action"
                >
                  {row.path}
                </Link>
              ),
            },
            {
              header: "What it is",
              priority: 3,
              cell: (row) => <DraftText root={root} row={row} part="detail" />,
            },
            {
              header: "What it does",
              priority: 2,
              cell: (row) => (
                <span className="text-ink-muted">
                  <DraftText root={root} row={row} part="description" />
                </span>
              ),
            },
            {
              header: "State",
              cell: (row) => <StatePill state={row.state} />,
            },
          ]}
        />
      ) : error ? null : (
        <Loading />
      )}
    </Page>
  );
}
