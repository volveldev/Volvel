import { outputColumns } from "@volvel/manifest";
import {
  Button,
  Dialog,
  Menu,
  MultiSelectField,
  Notice,
  SegmentedControl,
  SelectField,
  TextField,
} from "@volvel/ui";
import { Check, CircleAlert, Ellipsis, Pencil, Play } from "lucide-react";
import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ApiError, api, useLoad } from "../api.ts";
import { failureText, notify, takenText } from "../ask.tsx";
import type { CodeEditorHandle, Marker } from "../editor/CodeEditor.tsx";
import { CodeProblemList } from "../editor/CodeProblems.tsx";
import { plainEditorOnly } from "../editor/plain.ts";
import { PermissionTo, useMay } from "../kit/Can.tsx";
import { DiffView } from "../kit/DiffView.tsx";
import { DraftClash } from "../kit/DraftClash.tsx";
import { type DraftRead, putDraft, readDraft } from "../kit/draftApi.ts";
import { useDraftSave } from "../kit/draftSave.ts";
import { counted, listOf } from "../kit/format.ts";
import { useHistory } from "../kit/history.ts";
import { InPlaceText } from "../kit/InPlaceText.tsx";
import { keysOf, useShortcut } from "../kit/keys.ts";
import { ErrorState, Loading } from "../kit/LoadState.tsx";
import { useWide, WIDE } from "../kit/layout.tsx";
import { objectHref } from "../kit/objects.tsx";
import { type OwnedIn, ownedIn } from "../kit/ownership.ts";
import { PageHeader } from "../kit/PageHeader.tsx";
import { ModelStatusPill, modelStatusOf, writeModeSentence } from "../kit/pipelines.tsx";
import { DraftPresence } from "../kit/presence.tsx";
import { APPLIED_LABEL, ApplyingNotice, useProposalApplier } from "../kit/proposals.tsx";
import { ReadOnlyBar, TakeOverBar } from "../kit/ReadOnlyBar.tsx";
import { useRemoveDraft } from "../kit/RemoveDraftButton.tsx";
import type { Reference } from "../kit/references.tsx";
import { retryAfter } from "../kit/retry.ts";
import { SchemaReading } from "../kit/SchemaReading.tsx";
import {
  insertAtCursor,
  LimitChip,
  RowsTabs,
  SqlAndRows,
  TableBrowser,
  useWorkbenchMemory,
  WorkbenchFrame,
  type WorkbenchSchema,
} from "../kit/SqlWorkbench.tsx";
import { OwnershipTag } from "../kit/status.tsx";
import { useTitleObject } from "../kit/title.ts";
import { UndoRedo } from "../kit/UndoRedo.tsx";
import { Page } from "../ListScreen.tsx";
import { CodePreview, useCodePreview } from "../pipelines/CodePreview.tsx";
import type { DerivedModelFacts } from "../pipelines/DerivedTable.tsx";
import {
  ExtractColumnFields,
  ExtractPreview,
  ExtractSourceFields,
  FindingNotice,
  type ReadTableOfSource,
  useExtractPreview,
  useSourceReads,
} from "../pipelines/ExtractEditor.tsx";
import { factsOf, type ModelStatusList } from "../pipelines/graph.ts";
import {
  HowItUpdatesPopover,
  NextReadsLine,
  nextWindow,
  WRITE_MODE_TITLES,
} from "../pipelines/HowItUpdates.tsx";
import { ModelAccess } from "../pipelines/ModelAccess.tsx";
import { BackfillButton } from "../pipelines/ModelBackfill.tsx";
import { useColumnsTab } from "../pipelines/ModelColumns.tsx";
import {
  PART_KEYS,
  type SettingsProps,
  SettingsSheet,
  WritesKeys,
} from "../pipelines/ModelEditors.tsx";
import { ModelPreview, previewLimit, previewNote, usePreview } from "../pipelines/ModelPreview.tsx";
import {
  draftChanges,
  RailAccess,
  RailColumns,
  RailDraft,
  RailHowItUpdates,
  RailLineage,
  RailOpen,
  RailPencil,
  RailStatus,
  RailTests,
  RailWhenItRuns,
} from "../pipelines/ModelRail.tsx";
import { deployDraft, RunMenu } from "../pipelines/ModelRun.tsx";
import type { KnownColumn } from "../pipelines/ModelSettings.tsx";
import { testsCounted, useTestsTab } from "../pipelines/ModelTests.tsx";
import {
  folderOf,
  inSql,
  isCodeModel,
  isExtractModel,
  MODEL,
  MODEL_PATH,
  type ModelBody,
  type ModelChange,
  type ModelCheckAnswer,
  type ModelExtract,
  type ModelIssue,
  replaceTableAt,
  starterCodeModel,
  starterExtract,
  starterModel,
  suggestedNames,
  tidyModel,
} from "../pipelines/model.ts";
import { pipelineHref } from "../pipelines/pipelineRows.ts";
import { chipZone, type Paused, useNextRuns, WhenItRunsPopover } from "../pipelines/WhenItRuns.tsx";
import { Link, navigate, useNavigationGuard, useQueryValue, useUrlParam } from "../router.tsx";
import { useStreamConnected } from "../stream.ts";
import { useTaskEnd } from "../tasks.ts";
import { type LimitsBody, LimitsFields, useCodeChoices } from "./CodeSettings.tsx";
import { RepositorySource } from "./RepositorySource.tsx";
import { ResourceIdentity } from "./ResourceIdentity.tsx";
import type { Policy } from "./RowRules.tsx";
import { useWorkspaceZone } from "./ScheduleForm.tsx";

const CodeEditor = lazy(() =>
  import("../editor/CodeEditor.tsx").then((module) => ({ default: module.CodeEditor })),
);

type Schema = WorkbenchSchema;

interface Deployed {
  key: string;
  path: string;
  title: string | null;
  ownership: "ui" | "code";
  /** Where it is kept: in the repository when it was last deployed from there (#485). */
  keptIn?: OwnedIn | undefined;
  body: ModelBody;
}

/** A model as the editor opened it: what is deployed, and the draft over it. */
interface Opened {
  deployed: Deployed | undefined;
  draft: DraftRead<ModelBody> | undefined;
}

/** How long the editor waits after the last key before it asks for the check. */
const CHECK_AFTER_MS = 400;

/** Reads a resource, or nothing when there is none at the path. */
async function readDeployed(root: string, path: string): Promise<Deployed | undefined> {
  try {
    const found = await api.get<Deployed & { kind: string }>(`${root}/resources/${path}`);
    return found.kind === MODEL.kind ? found : undefined;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return undefined;
    throw error;
  }
}

/**
 * The model editor (#403): the SQL on the left, with the checks of every deploy run as it is
 * typed; every other setting in the drawer on the right; a preview below. A Source view shows the
 * whole file as it will be committed. Saving keeps a draft, as every editor of the workspace's
 * resources does; the draft is checked again when it is deployed.
 */
export function ModelEditor({
  root,
  link,
  path,
  editable,
}: {
  root: string;
  link: string;
  /** The model's path, or nothing for a new one. */
  path: string | undefined;
  /** Only a dev workspace keeps models. Others are given what is promoted to them. */
  editable: boolean;
}) {
  if (path === undefined) return <NewModel root={root} link={link} editable={editable} />;
  return <OpenModel key={path} root={root} link={link} path={path} editable={editable} />;
}

function OpenModel({
  root,
  link,
  path,
  editable,
}: {
  root: string;
  link: string;
  path: string;
  editable: boolean;
}) {
  useTitleObject(path);
  const schema = useLoad<Schema>(`${root}/queries/schema`);
  const graph = useLoad<{ models: { path: string }[] }>(`${root}/models/graph?drafts=true`);
  const [opened, setOpened] = useState<Opened | "missing">();
  const [loadError, setLoadError] = useState<unknown>();
  const [body, setBody] = useState<ModelBody>({ sql: "" });
  const [version, setVersion] = useState(0);
  const [view, setView] = useUrlParam<"sql" | "file">("view", "sql");
  const [reveal, setReveal] = useState<{ line: number; column?: number; at: number }>();
  const sqlEditor = useRef<CodeEditorHandle | null>(null);
  const codeEditor = useRef<CodeEditorHandle | null>(null);
  // A code model's output, read by a worker from the code each save (decision 0017 §2), waited
  // for as the script editor waits for its schema.
  // A new code model opens while its output is read: New model names the reading it started.
  const [readingAsked, setReadingAsked] = useQueryValue("reading");
  const [reading, setReading] = useState<string | undefined>(readingAsked ?? undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: taken once, then out of the address
  useEffect(() => {
    if (readingAsked) setReadingAsked(null);
  }, []);
  const [readingFailed, setReadingFailed] = useState<string>();

  const [saveFailure, setSaveFailure] = useState<string>();
  const keep = useDraftSave<ModelBody, { revision: number; schemaTaskId?: string }>({
    send: (now, at) =>
      putDraft<{ revision: number; schemaTaskId?: string }>(
        root,
        path,
        { ...MODEL, body: tidyModel(now) as unknown as Record<string, unknown> },
        at ? { revision: at } : { first: true },
      ),
    applied: (answer, _sent, newest) => {
      if (answer.schemaTaskId) {
        setReadingFailed(undefined);
        setReading(answer.schemaTaskId);
      }
      // Saved by itself: the header's Draft badge says so, not a toast on every change.
      if (newest) setSaveFailure(undefined);
      void load(false);
    },
    // Said in the header, with Retry, where the person is looking (the autosave tries again).
    failed: (error) => setSaveFailure(failureText(error)),
  });

  /** What is saved at the path now, put on the screen in place of what is there. */
  const load = useCallback(
    async (show = true) => {
      try {
        const [deployed, draft] = await Promise.all([
          readDeployed(root, path),
          readDraft<ModelBody>(root, path),
        ]);
        if (!deployed && !draft) {
          setOpened("missing");
          return;
        }
        setOpened({ deployed, draft });
        if (show) {
          const now = draft && !draft.deleted ? draft.body : (deployed?.body ?? { sql: "" });
          setBody(now);
          keep.reset(now, draft?.revision);
          setVersion((n) => n + 1);
        } else if (draft) {
          keep.know(draft.revision);
        }
      } catch (error) {
        setLoadError(error);
      }
    },
    [root, path, keep.reset, keep.know],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once for the path; the key remounts for another
  useEffect(() => {
    void load();
  }, []);

  const ready = opened !== undefined && opened !== "missing";
  const deployed = ready ? opened.deployed : undefined;
  const draft = ready ? opened.draft : undefined;
  const removing = draft?.deleted === true;
  const fromCode = deployed?.ownership === "code";
  const place = ownedIn(deployed?.ownership ?? "ui", deployed?.keptIn);
  // A model last deployed from the repository is changed there, until someone takes it over here
  // (#485): a draft over it is a take-over begun, as for other resources kept in the repository.
  const [takingOver, setTakingOver] = useState(false);
  const kept = !fromCode && place === "repository" && draft === undefined && !takingOver;
  const maySave = editable && schema.data?.maySave !== false;
  const readOnly = !maySave || fromCode || removing || kept;
  const draftState = !draft ? null : removing ? "removed" : deployed ? "changed" : "new";

  // ----- Changes, with Undo for the drawer's settings. The SQL and the code have the editor's
  // own; what a worker read from the code is the code's, and Undo leaves it be. -----
  const latest = useRef(body);
  latest.current = body;
  const history = useHistory<Omit<ModelBody, "sql">>(
    () => {
      const {
        sql: _sql,
        source: _source,
        output: _output,
        schemaSource: _schemaSource,
        entry: _entry,
        ...rest
      } = latest.current;
      return rest;
    },
    (settings) => {
      const { sql, source, output, schemaSource, entry } = latest.current;
      const next = {
        ...settings,
        sql,
        ...(source ? { source } : {}),
        ...(output ? { output } : {}),
        ...(schemaSource ? { schemaSource } : {}),
        ...(entry ? { entry } : {}),
      };
      setBody(next);
      keep.edit(next);
      setVersion((n) => n + 1);
    },
  );
  const change = (next: ModelChange, label: string, key?: string) => {
    if (readOnly) return;
    history.record(label, key);
    const merged = { ...latest.current, ...next } as ModelBody;
    setBody(merged);
    keep.edit(merged);
  };
  const changeSql = (sql: string) => {
    if (readOnly || sql === latest.current.sql) return;
    const merged = { ...latest.current, sql };
    setBody(merged);
    keep.edit(merged);
  };
  const changeCode = (text: string) => {
    if (readOnly || text === latest.current.source?.code) return;
    const merged: ModelBody = {
      ...latest.current,
      source: { language: "typescript", code: text },
    };
    setBody(merged);
    keep.edit(merged);
  };
  // What a worker read from the code just saved goes on screen, unless something was typed since:
  // it is the draft's, and taken without making it unsaved.
  const describing = useTaskEnd(root, reading, (task) => {
    setReading(undefined);
    if (task.status === "failed") {
      setReadingFailed(task.error?.message ?? "The worker could not read it.");
      return;
    }
    void readDraft<ModelBody>(root, path)
      .then((read) => {
        if (!read || read.revision !== keep.known() || keep.isDirty()) return;
        const next: ModelBody = { ...latest.current };
        if (read.body.output) next.output = read.body.output;
        if (read.body.schemaSource) next.schemaSource = read.body.schemaSource;
        latest.current = next;
        setBody(next);
        keep.adopt(next);
      })
      .catch(() => {});
  });
  // The assistant's proposals for this model's draft land here while it is open (decision 0010,
  // 3; #409). The SQL goes through the editor's own history, a step its Undo takes back; the
  // drawer's settings through the drawer's. Save keeps it, as it keeps typing: until then, Leave asks.
  const { applying } = useProposalApplier({
    kind: "model",
    path: ready ? path : undefined,
    read: () => latest.current as unknown as Record<string, unknown>,
    write: (proposed) => {
      const next = proposed as unknown as ModelBody;
      const { sql: _was, source: _wasCode, ...before } = latest.current;
      const { sql: _now, source: _nowCode, ...after } = next;
      if (JSON.stringify(before) !== JSON.stringify(after)) history.record(APPLIED_LABEL);
      if (sqlEditor.current && next.sql !== latest.current.sql) sqlEditor.current.apply(next.sql);
      const nextCode = next.source?.code;
      if (codeEditor.current && nextCode !== undefined && nextCode !== latest.current.source?.code)
        codeEditor.current.apply(nextCode);
      latest.current = next;
      setBody(next);
      keep.edit(next);
      setVersion((n) => n + 1);
    },
    readOnly,
  });
  useShortcut("undo", history.undo, { enabled: !readOnly });
  useShortcut("redo", history.redo, { enabled: !readOnly });
  useNavigationGuard(keep.dirty, `Your changes to ${path} are not saved.`);

  const save = async () => {
    if (readOnly || !ready) return false;
    return keep.save(true);
  };
  // Saved by keyboard, as every editor saves; asked for, it is said (a change saved on its own is not).
  // The same from the page and from inside the SQL or the code, whose editor takes ⌘S itself.
  const saveAsked = async () => {
    if (await save()) notify.success(`${path} is saved as a draft.`);
  };
  useShortcut("save", saveAsked, { enabled: !readOnly });
  // A change is saved to the draft a moment after the last one, as the flow editor and the app
  // builder save (#679: no Save button; the Draft badge says Saving…, then Not saved with Retry).
  // A save that fails is tried again, waiting longer each time, and given up after five tries
  // until the next change or Retry, so a lost connection is said, not hidden.
  const failures = useRef(0);
  const [gaveUp, setGaveUp] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `body` is the change that is waited after
  useEffect(() => {
    if (!keep.dirty || keep.saving || gaveUp || keep.clashed || readOnly || !ready) return;
    const wait = failures.current === 0 ? 1200 : retryAfter(failures.current);
    const timer = setTimeout(async () => {
      if (await keep.save()) {
        failures.current = 0;
        return;
      }
      failures.current += 1;
      if (failures.current >= 5) setGaveUp(true);
    }, wait);
    return () => clearTimeout(timer);
  }, [keep.dirty, keep.saving, gaveUp, keep.clashed, readOnly, ready, body]);
  const retrySave = () => {
    failures.current = 0;
    setGaveUp(false);
    void keep.save();
  };

  // ----- The check, as every deploy runs it, a moment after the last key. -----
  const [check, setCheck] = useState<ModelCheckAnswer & { sql: string }>();
  const [checkFailed, setCheckFailed] = useState<string>();
  const asked = JSON.stringify(tidyModel(body));
  useEffect(() => {
    if (!ready) return;
    let current = true;
    const timer = setTimeout(() => {
      api
        .post<ModelCheckAnswer>(`${root}/models/check`, {
          path,
          body: JSON.parse(asked),
          ...(draft?.renamedFrom ? { renamedFrom: draft.renamedFrom } : {}),
        })
        .then((answer) => {
          if (!current) return;
          setCheck({ ...answer, sql: (JSON.parse(asked) as ModelBody).sql });
          setCheckFailed(undefined);
        })
        .catch((error) => current && setCheckFailed(failureText(error)));
    }, CHECK_AFTER_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [asked, ready, root, path, draft?.renamedFrom]);
  const problems = check?.problems ?? [];
  const sqlProblems = problems.filter(inSql);
  const sqlMarkers: Marker[] = sqlProblems.map((problem) => ({
    line: problem.line ?? 1,
    column: problem.column ?? 1,
    message: problem.sentence ?? problem.message,
    severity: "error",
  }));

  // ----- The editor completes from the workspace's tables, and names the models too. -----
  useEffect(() => {
    if (!schema.data || plainEditorOnly()) return;
    const known = schema.data;
    const tables = known.tables.filter((table) => table.inSql !== false);
    const models = (graph.data?.models ?? [])
      .map((one) => one.path)
      .filter((one) => one !== path && !tables.some((table) => table.name === one));
    void import("../editor/monaco.ts").then(({ setSqlSchema }) =>
      setSqlSchema({
        ...known,
        tables: [
          ...tables,
          // A model only a draft makes has no table yet: its name is offered, its columns are not.
          ...models.map((name) => ({ name, display: null, columns: [] })),
        ],
      }),
    );
  }, [schema.data, graph.data, path]);

  // ----- The preview. -----
  const preview = usePreview(root);
  const previewColumns = preview.state.answer?.columns;
  // The columns of the SQL as it is now: a check or a preview of SQL typed over since gives none,
  // so a new test or a merge key is never offered a column the SQL no longer gives (#494).
  // An extract or a code model has no SQL: with no check either, undefined equals undefined.
  const checkedColumns = check && check.sql === body.sql ? check.columns : undefined;
  const previewedColumns = preview.state.sql === body.sql ? previewColumns : undefined;
  // A column's type: the preview's, else its derived table's as deployed, so the pickers that take
  // only some types (a key, the column it reads new rows by, what dates a version) list those.
  const builtColumns = schema.data?.tables.find((table) => table.name === path)?.columns;
  const columns: KnownColumn[] | undefined = useMemo(() => {
    const names = checkedColumns ?? previewedColumns?.map((one) => one.name);
    if (!names) return undefined;
    return names.map((name) => {
      // A preview says "unknown" of a column whose sample values are all empty.
      const previewed = previewedColumns?.find((one) => one.name === name)?.type;
      return {
        name,
        type:
          previewed && previewed !== "unknown"
            ? previewed
            : (builtColumns?.find((one) => one.name === name)?.type ?? previewed),
      };
    });
  }, [checkedColumns, previewedColumns, builtColumns]);

  // ----- A code model (decision 0017; #526): its code, its output's columns, its preview. -----
  const code = isCodeModel(body);
  const codeColumns: KnownColumn[] | undefined = useMemo(
    () =>
      body.output
        ? outputColumns(body.output).map((one) => ({
            name: one.name,
            ...(one.type ? { type: one.type } : {}),
          }))
        : undefined,
    [body.output],
  );
  const codePreview = useCodePreview(root, path);
  // The Preview button and ⌘↵ in the code go one way: the confirmation, the save, the run.
  const startCodePreview = useRef<() => void>(() => {});
  // The workspace's own names, so `ctx.table("orders")` completes and is checked, as in the
  // script editor. The editor works without them, so a failure to read them is not shown.
  const [declarations, setDeclarations] = useState<string>();
  useEffect(() => {
    if (!code || plainEditorOnly()) return;
    let live = true;
    api.text(`${root}/types.d.ts`).then(
      (text) => live && setDeclarations(text),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [root, code]);
  const [codeMarkers, setCodeMarkers] = useState<Marker[]>([]);

  // ----- An extract (decision 0018; #527): its source table, read by a worker, and its preview. -----
  const extracting = isExtractModel(body);
  const sourceReads = useSourceReads(
    root,
    extracting ? body.extract?.source || undefined : undefined,
  );
  const extractPreview = useExtractPreview(root);
  // Its columns are what the check made of the source table as a worker last read it.
  const extractColumns: KnownColumn[] | undefined = useMemo(
    () =>
      check?.extract && check.extract.columns.length > 0
        ? check.extract.columns.map((one) => ({ name: one.name, type: one.type }))
        : undefined,
    [check?.extract],
  );
  const changeExtract = (next: ModelExtract, label: string, key?: string) =>
    change({ extract: next }, label, key);
  const pickTable = (found: ReadTableOfSource | undefined, name: string) => {
    const source = latest.current.extract?.source ?? "";
    const mode = latest.current.writeMode ?? "replace";
    const keyed = mode === "merge" || mode === "history";
    const made = starterExtract({
      source,
      table: name,
      writeMode: keyed ? "merge" : "replace",
      key: found?.key,
      columns: found?.columns.map((one) => one.name),
    });
    change(
      {
        extract: made.extract,
        // A merge or a history keeps its key; one not chosen yet is the table's own.
        ...(keyed && !(latest.current.mergeKey?.length ?? 0) && made.mergeKey
          ? { mergeKey: made.mergeKey }
          : {}),
      },
      "the table it copies",
    );
  };

  // ----- The File view: the files, written by the manifest's writer, loaded when first shown. -----
  // `?view=source` was its address before it was called File (#679): it still opens it.
  const fileView = view === "file" || (view as string) === "source";
  const [files, setFiles] = useState<{ name: string; text: string; markers: Marker[] }[]>();
  const [fileAt, setFileAt] = useState(0);
  useEffect(() => {
    if (!fileView) return;
    let current = true;
    void import("../pipelines/modelSource.ts").then(({ modelFiles, fileMarkers }) => {
      if (!current) return;
      const made = modelFiles(path, JSON.parse(asked) as ModelBody, {
        key: deployed?.key,
        title: deployed?.title,
      });
      setFiles(
        made.map((file, at) => ({
          ...file,
          markers: at === 0 ? fileMarkers(file.name, file.text, problems) : [],
        })),
      );
    });
    return () => {
      current = false;
    };
  }, [fileView, asked, path, deployed?.key, deployed?.title, problems]);

  const show = (at: { line: number; column?: number }) => {
    setView("sql");
    setReveal({ ...at, at: Date.now() });
  };
  const putName = (problem: ModelIssue, name: string) => {
    if (problem.line === undefined || problem.column === undefined) return;
    const next = replaceTableAt(
      latest.current.sql,
      { line: problem.line, column: problem.column },
      name,
    );
    if (sqlEditor.current) sqlEditor.current.apply(next);
    changeSql(next);
  };

  // An extract (#527) or a code model (#526) has no SQL to show or preview: it reads as empty.
  const sql = body.sql ?? "";
  const runPreview = () => {
    // As many rows as the preview's limit chip asks for (#494, #674).
    const limit = previewLimit(preview.limit, check?.preview?.mostRows ?? 1000);
    if (!schema.data?.maySql || sql.trim() === "") return;
    setTab("preview");
    void preview.run(
      sql,
      { limit, mergeKey: body.writeMode === "merge" ? body.mergeKey : undefined },
      show,
    );
  };

  // ----- What the rail reads: the model's runs, its next runs, where alerts go, what reads it. -----
  const streaming = useStreamConnected();
  const statusAnswer = useLoad<ModelStatusList>(deployed ? `${root}/models/status` : null, {
    every: streaming ? undefined : 10_000,
  });
  const facts = factsOf(statusAnswer.data).get(path);
  const answered = statusAnswer.data?.models.find((one) => one.path === path);
  const status = modelStatusOf(facts ?? { last: null });
  const alerts = useLoad<{ default: { script?: string; notify?: string } }>(
    `${root}/alert-settings`,
  );
  const readers = useLoad<{ items: Reference[] }>(
    deployed || draft
      ? `${root}/references?kind=table&name=${encodeURIComponent(path)}&drafts=true`
      : null,
  );
  // The next runs of the triggers on screen, draft or deployed, as the scheduler works them out
  // (#671), for the rail and When it runs (#681); the zone they are said in.
  const nextRuns = useNextRuns(root, body.triggers);
  const workspaceZone = useWorkspaceZone(root);
  // When it runs is kept in the address, so a reload, or Back from the alert setting it links
  // to, opens it again (POLISH-006).
  const [whenParam, setWhenParam] = useUrlParam("when");
  const whenOpen = whenParam === "open";
  const mayRun = useMay(root, "model_run:write")("model_run:write");

  // ----- Its tests (#683): each with its last result, from the derived table's runs. -----
  const derived = useLoad<{ model?: DerivedModelFacts }>(
    deployed ? `${root}/tables/${path}` : null,
  );
  const testedRun = derived.data?.model?.runs.find((run) => run.tests.length > 0);
  const lastTests = testedRun
    ? { results: testedRun.tests, at: testedRun.finishedAt }
    : derived.data
      ? { results: [], at: null }
      : undefined;
  const testsTab = useTestsTab({
    tests: body.tests ?? [],
    deployed: deployed ? (deployed.body.tests ?? []) : undefined,
    setTests: (next, label) => change({ tests: next }, label),
    readOnly,
    columns: isCodeModel(body) ? codeColumns : isExtractModel(body) ? extractColumns : columns,
    tables: [
      ...(schema.data?.tables ?? [])
        .filter((table) => table.inSql !== false)
        .map((table) => table.name),
      ...(graph.data?.models ?? []).map((one) => one.path),
    ].filter((one, at, all) => all.indexOf(one) === at && one !== path),
    writeMode: body.writeMode ?? "replace",
    mergeKey: body.mergeKey,
    windowed: Boolean(body.incremental?.by || body.partition),
    // A code model's or an extract's rows come from a worker: their tests are not tried here.
    tryOn:
      isCodeModel(body) || isExtractModel(body) || sql.trim() === ""
        ? undefined
        : { root, path, sql },
    mayTry: schema.data?.maySql === true,
    problems: problems.filter((problem) => !inSql(problem)),
    last: lastTests,
    reading: deployed !== undefined && !derived.data && !derived.error,
    sample:
      preview.state.answer && preview.state.sql === body.sql ? preview.state.answer : undefined,
  });
  // `this` in a test's SQL completes with the model's columns.
  const thisColumns = JSON.stringify(columns ?? []);
  useEffect(() => {
    if (plainEditorOnly()) return;
    void import("../editor/monaco.ts").then(({ setSqlThis }) =>
      setSqlThis(JSON.parse(thisColumns) as KnownColumn[]),
    );
  }, [thisColumns]);

  // ----- The tabs under the SQL, and the editors the rail's pencils open. -----
  const memory = useWorkbenchMemory(root, "model");
  const setTab = memory.setTab;
  // What a code model reads, in a sheet beside the rail: the one part still edited in one (#679).
  const [editingReads, setEditingReads] = useState(false);
  // ----- Its columns (#682): each on its row, with its tests and whether a rule uses it. -----
  const columnsTab = useColumnsTab({
    body,
    deployed: deployed?.body,
    change,
    readOnly,
    kind: isCodeModel(body) ? "code" : isExtractModel(body) ? "extract" : "sql",
    columns: isCodeModel(body) ? codeColumns : isExtractModel(body) ? extractColumns : columns,
    built: builtColumns,
    previewed: preview.state.answer !== undefined && preview.state.sql === body.sql,
    previewFailed:
      preview.state.refusal && preview.state.sql === body.sql
        ? preview.state.refusal.message
        : undefined,
    pointable: (schema.data?.tables ?? [])
      .filter((table) => table.inSql !== false && !table.builtBy && table.name !== path)
      .map((table) => table.name),
    testTables: [
      ...(schema.data?.tables ?? [])
        .filter((table) => table.inSql !== false)
        .map((table) => table.name),
      ...(graph.data?.models ?? []).map((one) => one.path),
    ].filter((one, at, all) => all.indexOf(one) === at && one !== path),
    sample:
      preview.state.answer && preview.state.sql === body.sql ? preview.state.answer : undefined,
    tryOn:
      isCodeModel(body) || isExtractModel(body) || sql.trim() === ""
        ? undefined
        : { root, path, sql },
    mayTry: schema.data?.maySql === true,
    last: lastTests,
    reading: deployed !== undefined && !derived.data && !derived.error,
    problems: problems.filter(
      (problem) =>
        !inSql(problem) &&
        ["columns", "display", "indexes"].includes(
          (problem.field ?? "").replace(/^\/body/, "").split("/")[1] ?? "",
        ),
    ),
    onAccess: () => setTab("access"),
  });
  const [comparing, setComparing] = useState(false);
  // Wide, the rail is a column of its own; narrower, it is the Settings tab beside Preview.
  const railShown = useWide(WIDE.inspector);
  const tablet = useWide(WIDE.rail);

  const removal = useRemoveDraft({
    root,
    kind: MODEL.kind,
    path,
    noun: "model",
    // biome-ignore lint/suspicious/noThenProperty: RemoveDraftButton's own name for what follows its words
    then: "Its derived table and its rows stay, as every table's do.",
    state: removing ? "removed" : draft ? "draft" : fromCode || kept ? "repository" : "deployed",
    onDone: (did) => {
      if (did === "discarded" && !deployed) {
        navigate(`${link}/pipelines`, { replace: true });
        return;
      }
      setTakingOver(false);
      void load();
    },
  });

  const page = (children: ReactNode) => (
    <Page title={path} mono fill>
      {children}
    </Page>
  );
  if (loadError) return page(<ErrorState error={loadError as Error} onRetry={() => void load()} />);
  if (schema.error) return page(<ErrorState error={schema.error} onRetry={schema.reload} />);
  if (opened === "missing") {
    return page(
      <>
        <Notice tone="attention">
          There is no model at {path}. It was discarded or removed, or the address is wrong.
        </Notice>
        {/* Offered as the editor's Save is: with resource:write (#494). */}
        {editable && schema.data?.maySave === true ? (
          <div>
            <Button onClick={() => navigate(`${link}/pipelines/new`)}>New model</Button>
          </div>
        ) : null}
      </>,
    );
  }
  if (!opened || !schema.data) return page(<Loading what="the model" />);
  const maySql = schema.data.maySql;
  const tableNames = [
    ...schema.data.tables.filter((table) => table.inSql !== false).map((table) => table.name),
    ...(graph.data?.models ?? []).map((one) => one.path),
  ].filter((one, at, all) => all.indexOf(one) === at && one !== path);

  const folder = folderOf(path);
  const name = folder ? path.slice(folder.length + 1) : path;
  const changes = draftChanges(deployed?.body, body);
  const knownColumns = code ? codeColumns : extracting ? extractColumns : columns;
  const inputNames = code
    ? (body.reads ?? [])
    : extracting
      ? body.extract?.source && body.extract.table
        ? [`${body.extract.source}.${body.extract.table}`]
        : []
      : (check?.inputs ?? []).filter((one) => one.kind !== "unknown").map((one) => one.name);

  // What every editor of a part of the settings is given.
  const settings: SettingsProps = {
    root,
    link,
    path,
    body,
    deployed: deployed?.body,
    change,
    readOnly,
    columns: knownColumns,
    extract:
      extracting && body.extract
        ? { source: body.extract.source, table: body.extract.table }
        : undefined,
    tables: tableNames,
    inputs: check?.inputs,
    problems: problems.filter((problem) => !inSql(problem)),
    onReveal: show,
    version,
    isNew: !deployed,
    drafted: !deployed || draft !== undefined || keep.dirty,
    code: code
      ? {
          reads: (
            <MultiSelectField
              label="Tables its code reads"
              hint="It runs after the models it reads, and ctx.table reads only these."
              value={body.reads ?? []}
              options={[
                ...tableNames.map((one) => ({ value: one, label: one })),
                ...(body.reads ?? [])
                  .filter((one) => !tableNames.includes(one))
                  .map((one) => ({ value: one, label: `${one} (not found)` })),
              ]}
              disabled={readOnly}
              placeholder="None"
              onChange={(next) => change({ reads: next }, "the change to what it reads")}
            />
          ),
          runsOn: (
            <CodeRunsOn
              root={root}
              body={body}
              readOnly={readOnly}
              problems={problems}
              change={(next) => change(next as ModelChange, "the change to how it runs", "runs")}
            />
          ),
        }
      : undefined,
  };

  // ----- Taking it over, discarding the draft, deploying it. -----
  const takeOver = async () => {
    setTakingOver(true);
    // Take over makes the draft (board 07): what is deployed, kept in the console from its deploy.
    await keep.save(true);
  };
  const deploy = async () => {
    if (keep.dirty && !(await keep.save())) return;
    const said =
      draftState === "new"
        ? "It is made, and its table with it."
        : draftState === "removed"
          ? "It is removed. Its table and its rows stay."
          : changes.length > 0
            ? `It changes ${listOf(changes)}.`
            : "";
    if (await deployDraft(root, path, said)) void load();
  };

  // ----- The header: the pipeline and the name, its status, its draft or where it is kept. -----
  const saving =
    gaveUp || (saveFailure && keep.dirty && !keep.saving)
      ? "failed"
      : keep.saving || keep.dirty
        ? "saving"
        : undefined;
  const badge =
    saving === "failed" ? (
      <span
        role="alert"
        data-draft-badge="failed"
        className="inline-flex shrink-0 items-center gap-1.5 rounded-inner border border-danger/40 bg-danger-soft px-1.5 py-0.5 text-meta text-danger"
      >
        <span title={saveFailure}>Not saved</span>
        <button type="button" className="font-medium underline" onClick={retrySave}>
          Retry
        </button>
      </span>
    ) : saving === "saving" && !readOnly ? (
      <span
        data-draft-badge="saving"
        aria-live="polite"
        className="inline-flex shrink-0 items-center gap-1 rounded-inner border border-attention/40 bg-attention-soft px-1.5 py-0.5 text-meta text-attention"
      >
        <Pencil aria-hidden="true" size={14} /> Saving…
      </span>
    ) : draftState ? (
      <span
        data-draft-badge={draftState}
        className="inline-flex shrink-0 items-center gap-1 rounded-inner border border-attention/40 bg-attention-soft px-1.5 py-0.5 text-meta text-attention"
      >
        <Pencil aria-hidden="true" size={14} />
        {draftState === "removed"
          ? "Removing"
          : draftState === "new"
            ? "Draft, never deployed"
            : changes.length > 0
              ? `Draft · ${counted(changes.length, "change")}`
              : "Draft"}
      </span>
    ) : (
      <span className="shrink-0">
        <OwnershipTag place={place} />
      </span>
    );
  const backfill = deployed && !removing && body.incremental?.by;
  const more = [
    ...(!tablet && draft && maySave
      ? [{ label: "Deploy draft", onSelect: () => void deploy() }]
      : []),
    ...(maySave && removal.offered && (draft || !(fromCode || kept))
      ? [
          {
            label: removal.words.button,
            danger: draftState !== "removed",
            separated: !tablet,
            onSelect: () => void removal.run(null),
          },
        ]
      : []),
  ];
  const header = (
    <div className="flex shrink-0 flex-col border-line border-b px-4 pt-3 pb-2">
      <PageHeader
        compact
        mono
        title={
          <>
            {folder ? (
              <>
                <Link
                  to={objectHref(link, "pipeline", folder)}
                  className="text-ink-muted no-underline hover:underline"
                >
                  {folder}
                </Link>
                {/* Spaced by its margin, not by spaces: the heading reads as the path. */}
                <span className="mx-2 text-ink-subtle">/</span>
              </>
            ) : null}
            <span className="font-semibold" title={path}>
              {name}
            </span>
          </>
        }
        state={
          <>
            {maySave && !kept && !fromCode && !removing ? (
              <ResourceIdentity
                root={root}
                link={link}
                row={{ path, kind: MODEL.kind, ownership: deployed?.ownership ?? "ui" }}
                label="Name and path"
                pencil
                unsaved={keep.dirty}
                removing={removing}
                onDone={(next) => {
                  if (next !== path) navigate(`${link}/pipelines/edit/${next}`);
                  else void load();
                }}
              />
            ) : null}
            {/* Said once its runs are read: "Never built" is not said of one whose runs are loading. */}
            {deployed && statusAnswer.data ? (
              <span className="shrink-0 text-body-sm" data-model-status={status}>
                <ModelStatusPill status={status} built={Boolean(facts?.last)} />
              </span>
            ) : null}
            {badge}
            <DraftPresence root={root} path={path} editing={!readOnly} noun="model" />
          </>
        }
        actions={
          <>
            {readOnly || !tablet ? null : <UndoRedo history={history} />}
            {/* Backfills what is deployed, so it is offered whatever the draft says (#530). */}
            {tablet && backfill ? <BackfillButton root={root} link={link} path={path} /> : null}
            <RunMenu
              root={root}
              link={link}
              path={path}
              deployed={deployed !== undefined && !removing}
              drafted={draft !== undefined}
              may={mayRun}
            />
            {tablet && draft && maySave ? (
              <Button size="small" variant="primary" onClick={() => void deploy()}>
                Deploy draft
              </Button>
            ) : null}
            {more.length > 0 ? (
              <Menu
                label={<Ellipsis aria-hidden="true" size={16} />}
                ariaLabel={`More for ${path}`}
                align="end"
                triggerClassName="inline-flex size-7 items-center justify-center rounded-control text-ink-muted hover:bg-hover hover:text-ink pointer-coarse:size-9"
                items={more}
              />
            ) : null}
          </>
        }
        after={
          <InPlaceText
            value={body.description ?? ""}
            label="What this table holds"
            empty="Say what this table holds"
            readOnly={readOnly}
            onSave={(text) => change({ description: text || undefined }, "the description")}
          />
        }
      />
    </div>
  );

  // ----- What a person should know first, each said once, in a line. -----
  const notices = (
    <>
      {keep.clashed ? (
        <DraftClash what="model" mine={() => body.sql} onTake={() => load()} />
      ) : null}
      {check?.finding ? <FindingNotice finding={check.finding} link={link} /> : null}
    </>
  );
  // The thin bar above the SQL (board 05): why it is read only, and the way to change it here.
  const bar = fromCode ? (
    <TakeOverBar edge noun="model" name={path} how="code" />
  ) : kept ? (
    <TakeOverBar
      edge
      noun="model"
      name={path}
      how="kept"
      onTakeOver={maySave ? takeOver : undefined}
    />
  ) : removing ? (
    <ReadOnlyBar
      edge
      action={
        maySave ? (
          <Button size="small" onClick={() => void removal.run(null)}>
            {removal.words.button}
          </Button>
        ) : undefined
      }
    >
      Read-only. This model is removed in your drafts; what is shown is what is deployed now.
    </ReadOnlyBar>
  ) : !editable ? (
    <ReadOnlyBar edge>
      Read-only. Models are written in a dev workspace and promoted to this one.
    </ReadOnlyBar>
  ) : !maySave ? (
    <ReadOnlyBar edge>
      Read-only. Changing a model takes <PermissionTo permission="resource:write" />.
    </ReadOnlyBar>
  ) : null;

  // ----- The SQL, or the code, or the extract; and the File view. -----
  const firstTab = code ? "Code" : extracting ? "Extract" : "SQL";
  const filePath = files?.[fileAt]?.name ?? files?.[0]?.name;
  const toolbar = (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-line border-b px-3 py-1.5">
      <SegmentedControl
        label="Show"
        size="small"
        value={fileView ? "file" : "sql"}
        options={[
          { value: "sql", label: firstTab },
          { value: "file", label: "File" },
        ]}
        onChange={(next) => setView(next as "sql" | "file")}
      />
      {fileView && filePath ? (
        <code
          className="min-w-0 truncate font-mono text-code-sm text-ink-muted"
          title={`platform/${filePath}`}
        >
          platform/{filePath}
        </code>
      ) : null}
      <span className="flex-1" />
      <CheckLine check={check} failed={checkFailed} />
      {code || extracting ? null : (
        <Button
          size="small"
          loading={Boolean(preview.state.started)}
          disabled={!maySql || sql.trim() === ""}
          onClick={runPreview}
          keys={keysOf("run")}
        >
          <Play aria-hidden="true" size={14} /> Preview
        </Button>
      )}
    </div>
  );
  const editorPane = (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <ApplyingNotice applying={applying} />
      {toolbar}
      {bar}
      {fileView ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {files && files.length > 1 ? (
            <div className="shrink-0 px-3 pt-1.5">
              <SegmentedControl
                label="Which file"
                size="small"
                value={String(fileAt)}
                options={files.map((file, at) => ({
                  value: String(at),
                  label: file.name.slice(file.name.lastIndexOf("/") + 1),
                }))}
                onChange={(next) => setFileAt(Number(next))}
              />
            </div>
          ) : null}
          {files ? (
            <div className="min-h-0 flex-1">
              <Suspense fallback={<Loading />}>
                <CodeEditor
                  key={fileAt}
                  label={`File of ${path}`}
                  language={files[fileAt]?.name.endsWith(".ts") ? "typescript" : "yaml"}
                  path={`models/${files[fileAt]?.name ?? `${path}.model.yaml`}`}
                  value={files[fileAt]?.text ?? ""}
                  readOnly
                  height="100%"
                  problems={files[fileAt]?.markers ?? []}
                />
              </Suspense>
            </div>
          ) : (
            <Loading what="the file" />
          )}
        </div>
      ) : code ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
            {body.source ? (
              <Suspense fallback={<Loading />}>
                <CodeEditor
                  label={`Code of ${path}`}
                  handle={codeEditor}
                  language="typescript"
                  path={`models/${path}.model.ts`}
                  declarations={declarations}
                  value={body.source.code}
                  onChange={changeCode}
                  readOnly={readOnly}
                  height="100%"
                  onMarkers={setCodeMarkers}
                  onRun={readOnly ? undefined : () => startCodePreview.current()}
                  onSave={readOnly ? undefined : () => void saveAsked()}
                  reveal={reveal}
                />
              </Suspense>
            ) : (
              // Kept in the repository: its code is in the bundle, read-only here.
              <div className="h-full overflow-y-auto p-3">
                <RepositorySource root={root} path={path} />
              </div>
            )}
          </div>
          <SchemaReading
            waiting={describing.waiting}
            slow={describing.slow}
            failed={readingFailed}
          />
          {codeMarkers.length > 0 ? (
            <section
              aria-label="Problems in the code"
              className="flex max-h-32 shrink-0 flex-col gap-1 overflow-y-auto px-3 py-2"
            >
              <CodeProblemList
                markers={codeMarkers}
                build={[]}
                onShow={(line, column) => setReveal({ line, column, at: Date.now() })}
              />
            </section>
          ) : null}
        </div>
      ) : extracting && body.extract ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto p-3">
          <ExtractSourceFields
            link={link}
            reads={sourceReads}
            source={body.extract.source}
            table={body.extract.table}
            readOnly={readOnly}
            problems={problems}
            onSource={(next) =>
              changeExtract({ source: next, table: "" }, "the data source it copies")
            }
            onTable={pickTable}
          />
          {(() => {
            const found = sourceReads.read.data?.items.find(
              (one) => one.name === body.extract?.table,
            );
            return found && body.extract ? (
              <ExtractColumnFields
                extract={body.extract}
                table={found}
                readOnly={readOnly}
                problems={problems}
                lines={check?.extract?.lines ?? []}
                onChange={changeExtract}
              />
            ) : null;
          })()}
        </div>
      ) : (
        <div className="min-h-0 flex-1">
          <Suspense fallback={<Loading />}>
            <CodeEditor
              label={`SQL of ${path}`}
              handle={sqlEditor}
              language="sql"
              path={`models/${path}.sql`}
              value={sql}
              onChange={changeSql}
              readOnly={readOnly}
              height="100%"
              problems={sqlMarkers}
              onRun={runPreview}
              onSave={() => void saveAsked()}
              reveal={reveal}
            />
          </Suspense>
        </div>
      )}
      {problems.length > 0 ? (
        <div className="max-h-36 shrink-0 overflow-y-auto border-line border-t px-3 py-2">
          <ProblemList problems={problems} onShow={show} onUse={readOnly ? undefined : putName} />
        </div>
      ) : null}
    </div>
  );

  // ----- The rail: the model's settings as sentences, in a fixed order (#679). -----
  const pencil = (label: string) => (
    <RailPencil label={label} readOnly={readOnly} onClick={() => setEditingReads(true)} />
  );
  const tabLink = (id: "columns" | "tests" | "access", label: string) => (
    <RailOpen label={label} onClick={() => setTab(id)} />
  );
  // What its next run reads: from the draft's values and what its last run kept (#680).
  const updatesWindow = nextWindow(
    body,
    deployed ? (statusAnswer.data ? (answered?.kept ?? null) : undefined) : null,
    deployed !== undefined,
  );
  // When it runs (#681): where the workspace's alerts go (decision 3), what it runs after, and
  // what holds its schedule.
  const alertsSet = alerts.data
    ? [
        ...(alerts.data.default.notify ? [alerts.data.default.notify] : []),
        ...(alerts.data.default.script ? [`the script ${alerts.data.default.script}`] : []),
      ]
    : undefined;
  const alertsTo = {
    to: alertsSet ? (alertsSet.length > 0 ? listOf(alertsSet) : null) : undefined,
    failed: Boolean(alerts.error && !alerts.data),
    link: `${link}/alerts`,
  };
  const after = code
    ? (body.reads ?? []).filter((one) => (graph.data?.models ?? []).some((m) => m.path === one))
    : extracting
      ? []
      : [
          ...new Set(
            (check?.inputs ?? []).filter((one) => one.kind === "model").map((one) => one.name),
          ),
        ];
  const paused: Paused | undefined = facts?.paused
    ? facts.pausedBy === "folder"
      ? { by: "the pipeline", resume: pipelineHref(link, folderOf(path)) }
      : facts.pausedBy === "workspace"
        ? { by: "the workspace", resume: `${link}/triggers` }
        : facts.pausedBy === "instance"
          ? { by: "the instance" }
          : { by: "itself", resume: pipelineHref(link, folderOf(path), path) }
    : undefined;
  const whenProps = {
    root,
    body,
    deployed: deployed?.body,
    change,
    readOnly,
    inputs: inputNames,
    after,
    extract: extracting,
    runsOn: settings.code?.runsOn,
    problems: problems.filter((one) => /^\/body\/(triggers|freshness)/.test(one.field ?? "")),
    next: nextRuns,
    workspaceZone,
    paused,
    alerts: alertsTo,
  };
  const whenPencil = (
    <WhenItRunsPopover
      {...whenProps}
      code={code}
      side={railShown ? "left" : "bottom"}
      open={whenOpen}
      onOpenChange={(open) => setWhenParam(open ? "open" : undefined)}
      trigger={<RailPencil label="Change when it runs" readOnly={readOnly} />}
    />
  );
  const rail = (
    <div className="flex min-w-0 flex-col gap-3" data-model-rail="">
      <RailStatus
        link={link}
        deployed={deployed !== undefined}
        loading={!statusAnswer.data}
        failed={Boolean(statusAnswer.error && !statusAnswer.data)}
        onRetry={() => void statusAnswer.reload()}
        status={
          statusAnswer.data
            ? {
                status,
                facts,
                nextRuns:
                  answered && "nextRuns" in answered
                    ? ((answered as { nextRuns?: string[] }).nextRuns ?? [])
                    : facts?.nextRunAt
                      ? [facts.nextRunAt]
                      : [],
                inputs: inputNames,
                since: facts?.current
                  ? ((facts.current as { startedAt?: string | null }).startedAt ?? null)
                  : null,
              }
            : undefined
        }
        mode={(deployed?.body ?? body).writeMode ?? "replace"}
      />
      {draftState ? (
        <RailDraft
          state={draftState}
          changes={changes}
          onCompare={() => setComparing(true)}
          more={
            maySave && removal.offered
              ? [
                  {
                    label: removal.words.button,
                    danger: draftState !== "removed",
                    onSelect: () => void removal.run(null),
                  },
                ]
              : []
          }
        />
      ) : null}
      <RailHowItUpdates
        body={body}
        deployed={deployed?.body}
        copies={extracting}
        readOnly={readOnly}
        next={
          <NextReadsLine
            body={body}
            window={updatesWindow}
            copies={extracting}
            code={Boolean(code)}
          />
        }
        popover={(at) => (
          <HowItUpdatesPopover
            {...at}
            beside={railShown}
            settings={settings}
            window={updatesWindow}
            bar={readOnly ? bar : undefined}
            saveFailure={
              saving === "failed" ? (saveFailure ?? "the draft could not be saved.") : undefined
            }
          />
        )}
      />
      <RailWhenItRuns
        body={body}
        inputs={inputNames}
        after={after}
        next={nextRuns}
        zone={chipZone(body.triggers ?? [], workspaceZone)}
        paused={paused}
        alerts={alertsTo}
        extract={extracting}
        code={code}
        readOnly={readOnly}
        active={whenOpen}
        edit={whenPencil}
        onSet={() => setWhenParam("open")}
      />
      <RailLineage
        link={link}
        reads={
          code
            ? (body.reads ?? []).map((one) => ({
                name: one,
                kind: (graph.data?.models ?? []).some((model) => model.path === one)
                  ? ("model" as const)
                  : ("table" as const),
              }))
            : extracting
              ? body.extract?.source && body.extract.table
                ? [
                    {
                      name: `${body.extract.source}.${body.extract.table}`,
                      kind: "source" as const,
                      to: `${link}/sources/${body.extract.source}?item=${encodeURIComponent(body.extract.table)}`,
                    },
                  ]
                : []
              : check?.inputs.map((input) => ({
                  name: input.name,
                  kind: input.kind,
                  onReveal: () => show({ line: input.line, column: input.column }),
                }))
        }
        readBy={
          !deployed && !draft
            ? []
            : readers.data
              ? readers.data.items
                  .filter(
                    (one, at, all) =>
                      all.findIndex(
                        (other) => other.by.path === one.by.path && other.by.kind === one.by.kind,
                      ) === at,
                  )
                  .map((one) => ({
                    name: one.by.path,
                    kind: one.by.kind === "model" ? ("model" as const) : ("other" as const),
                    to: objectHref(link, one.by.kind, one.by.path),
                  }))
              : undefined
        }
        from={code ? "Runs after what it reads." : extracting ? undefined : "From the SQL."}
        edit={code ? pencil("Change what it reads") : undefined}
      />
      <RailColumns
        columns={knownColumns?.map((one) => one.name)}
        body={body}
        open={tabLink("columns", "Columns")}
      />
      <RailTests
        tests={(body.tests ?? []).length}
        reading={deployed !== undefined && !derived.data && !derived.error}
        last={lastTests ? testsCounted(body.tests ?? [], lastTests) : undefined}
        open={tabLink("tests", "Tests")}
      />
      <RailAccess policy={body.rules as Policy | undefined} open={tabLink("access", "Access")} />
    </div>
  );

  // ----- Under the SQL: the preview, and the lists of the model, each a tab. -----
  const rulesCount =
    body.rules && (body.rules as Policy).type === "rules"
      ? ((body.rules as Extract<Policy, { type: "rules" }>).rules.length ?? 0)
      : undefined;
  const previewTab = code ? (
    readOnly ? (
      <p className="m-0 px-3 py-3 text-body-sm text-ink-muted">
        A code model's preview runs its code, for whoever may change it.
      </p>
    ) : (
      <div className="px-3 py-3">
        <CodePreview
          preview={codePreview}
          trigger={startCodePreview}
          path={path}
          code={body.source?.code ?? ""}
          columns={codeColumns ?? []}
          pool={body.worker}
          limitSeconds={body.timeoutSeconds}
          dirty={keep.dirty || !draft}
          describing={describing.waiting}
          describeFailed={readingFailed !== undefined}
          onSaveFirst={() => keep.save(true)}
          onPlace={show}
        />
      </div>
    )
  ) : extracting && body.extract ? (
    <div className="px-3 py-3">
      <ExtractPreview
        preview={extractPreview}
        extract={body.extract}
        pool={sourceReads.read.data?.pool ?? null}
        link={link}
        ready={
          !body.extract.source
            ? "Choose a data source to preview its rows."
            : !body.extract.table
              ? "Choose a table to preview its rows."
              : !sourceReads.read.data?.bound
                ? "The data source is not set up here."
                : !sourceReads.read.data.items.some((one) => one.name === body.extract?.table)
                  ? "Read the source's tables to preview this one."
                  : undefined
        }
      />
    </div>
  ) : (
    <ModelPreview
      preview={preview}
      sql={sql}
      mergeKey={body.mergeKey}
      writeMode={body.writeMode ?? "replace"}
      limits={check?.preview}
      maySql={maySql}
      onPlace={show}
    />
  );
  const rows = (
    <RowsTabs
      root={root}
      screen="model"
      label="The model's preview and settings"
      value={memory.tab}
      onChange={setTab}
      tabs={[
        {
          id: "preview",
          label: "Preview",
          ...(previewNote(preview) ? { note: previewNote(preview) as string } : {}),
          content: previewTab,
        },
        {
          id: "columns",
          label: "Columns",
          ...(knownColumns ? { count: knownColumns.length } : {}),
          content: columnsTab.content,
        },
        {
          id: "tests",
          label: "Tests",
          ...(testsTab.note ? { note: testsTab.note } : {}),
          content: (
            <div className="flex min-w-0 flex-col" data-settings-part="tests">
              {testsTab.content}
              <div className="px-3 pb-3">
                <WritesKeys keys={PART_KEYS.tests({ code: Boolean(code), extract: extracting })} />
              </div>
            </div>
          ),
        },
        {
          id: "access",
          label: "Access",
          ...(rulesCount !== undefined ? { note: counted(rulesCount, "rule") } : {}),
          content: <ModelAccess settings={settings} />,
        },
        ...(railShown
          ? []
          : [
              {
                id: "settings",
                label: "Settings",
                content: <div className="px-3 py-3">{rail}</div>,
              },
            ]),
      ]}
      end={
        memory.tab === "tests" ? (
          testsTab.actions
        ) : memory.tab === "columns" ? (
          columnsTab.end
        ) : code || extracting || !maySql ? (
          <span />
        ) : (
          <LimitChip
            value={previewLimit(preview.limit, check?.preview?.mostRows ?? 1000)}
            most={check?.preview?.mostRows ?? 1000}
            onChange={preview.setLimit}
          />
        )
      }
    />
  );

  return (
    <WorkbenchFrame
      browser={
        <TableBrowser
          root={root}
          link={link}
          schema={schema}
          leaveOut={path}
          {...(code || extracting || readOnly || fileView
            ? {}
            : {
                onInsert: (one: string) =>
                  insertAtCursor(sqlEditor, one, latest.current.sql ?? "", changeSql),
              })}
        />
      }
    >
      <section
        aria-label={`The model ${path}`}
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas"
      >
        {header}
        <div className="flex shrink-0 flex-col gap-2 empty:hidden [&:not(:empty)]:px-4 [&:not(:empty)]:py-2">
          {notices}
        </div>
        <div className="flex min-h-0 flex-1">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <SqlAndRows sql={editorPane} rows={rows} />
          </div>
          {railShown ? (
            <aside
              aria-label="The model's settings"
              className="w-80 shrink-0 overflow-y-auto border-line border-l px-3 py-3 2xl:w-[22rem]"
            >
              {rail}
            </aside>
          ) : null}
        </div>
      </section>
      <SettingsSheet
        open={editingReads}
        onClose={() => setEditingReads(false)}
        title="What it reads"
        part="lineage"
        settings={settings}
      />
      <Dialog
        open={comparing}
        onClose={() => setComparing(false)}
        title={`Compare ${path} with what is deployed`}
        size="wide"
      >
        {comparing && deployed ? (
          <CompareWithDeployed path={path} deployed={deployed} now={body} />
        ) : null}
      </Dialog>
    </WorkbenchFrame>
  );
}

/** The model's file as deployed, beside the draft's, line by line (F10: the same writer). */
function CompareWithDeployed({
  path,
  deployed,
  now,
}: {
  path: string;
  deployed: Deployed;
  now: ModelBody;
}) {
  const [texts, setTexts] = useState<{ before: string; after: string }>();
  useEffect(() => {
    let current = true;
    void import("../pipelines/modelSource.ts").then(({ modelFile }) => {
      if (!current) return;
      const options = { key: deployed.key, title: deployed.title };
      setTexts({
        before: modelFile(path, deployed.body, options).text,
        after: modelFile(path, tidyModel(now) as ModelBody, options).text,
      });
    });
    return () => {
      current = false;
    };
  }, [path, deployed, now]);
  if (!texts) return <Loading what="the files" />;
  return (
    <DiffView
      before={texts.before}
      after={texts.after}
      beforeLabel="Deployed"
      afterLabel="Your draft"
    />
  );
}

/**
 * What a code model's code runs with on a worker: what it uses, its pool, its time and memory, and
 * its retries. The script editor's fields (`LimitsFields`), one set for both (POLISH-002). Its
 * lists are read only when a code model is open.
 */
function CodeRunsOn({
  root,
  body,
  readOnly,
  problems,
  change,
}: {
  root: string;
  body: ModelBody;
  readOnly: boolean;
  problems: readonly ModelIssue[];
  change: (next: Partial<LimitsBody>) => void;
}) {
  const choices = useCodeChoices(root);
  return (
    <LimitsFields
      kind="model"
      noun="code model"
      body={body as unknown as LimitsBody}
      change={change}
      changeFailure={() => {}}
      readOnly={readOnly}
      fieldError={(pointer) => {
        const found = problems.find((one) => (one.field ?? "").startsWith(pointer));
        return found ? (found.sentence ?? found.message) : undefined;
      }}
      choices={choices}
    />
  );
}

/** Whether the model passes the checks, in one line beside the view's switch. */
function CheckLine({
  check,
  failed,
}: {
  check: ModelCheckAnswer | undefined;
  failed?: string | undefined;
}) {
  if (failed) {
    return <span className="text-body-sm text-attention">The checks could not run: {failed}</span>;
  }
  if (!check) return <span className="text-body-sm text-ink-muted">Checking…</span>;
  const n = check.problems.length;
  // Short, as board 05 says it: the checks a deploy runs pass, or how many problems it would refuse.
  return (
    <span
      aria-live="polite"
      data-check={n === 0 ? "passes" : "fails"}
      title={n === 0 ? "Passes the checks a deploy runs." : "A deploy would refuse it."}
      className={`inline-flex items-center gap-1 text-body-sm ${n === 0 ? "text-success" : "text-danger"}`}
    >
      {n === 0 ? (
        <Check aria-hidden="true" size={14} />
      ) : (
        <CircleAlert aria-hidden="true" size={14} />
      )}
      {n === 0 ? "Checks pass" : `${n} ${n === 1 ? "problem" : "problems"}`}
    </span>
  );
}

/** Every problem the check found, in the CLI's words, each with the way to it. */
function ProblemList({
  problems,
  onShow,
  onUse,
}: {
  problems: readonly ModelIssue[];
  onShow: (at: { line: number; column?: number }) => void;
  onUse: ((problem: ModelIssue, name: string) => void) | undefined;
}) {
  if (problems.length === 0) return null;
  return (
    <section aria-label="Problems" className="flex flex-col gap-2">
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {problems.map((problem) => {
          const names = inSql(problem) ? suggestedNames(problem) : [];
          return (
            <li
              key={`${problem.field}:${problem.line}:${problem.column}:${problem.message}`}
              className="flex min-w-0 flex-col gap-1 rounded-control border border-danger/30 bg-danger-soft px-3 py-2 text-body-sm"
            >
              <span className="[overflow-wrap:anywhere]">
                {inSql(problem) && problem.line !== undefined ? (
                  <button
                    type="button"
                    className="me-1 font-mono text-code-sm text-action underline"
                    onClick={() =>
                      onShow({
                        line: problem.line as number,
                        ...(problem.column ? { column: problem.column } : {}),
                      })
                    }
                  >
                    Line {problem.line}
                    {problem.column ? `, column ${problem.column}` : ""}
                  </button>
                ) : null}
                {problem.sentence ?? problem.message}
              </span>
              {names.length > 0 && onUse ? (
                <span className="flex flex-wrap gap-1.5">
                  {names.map((name) => (
                    <Button key={name} size="small" onClick={() => onUse(problem, name)}>
                      Use {name}
                    </Button>
                  ))}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * A new model: what it is written in, its pipeline (a folder), its name, how it writes, and the
 * table it reads first. It is made as a draft that passes the checks, and opens in the editor. A
 * code model (#526) starts from code that declares its output and yields a row.
 */
function NewModel({ root, link, editable }: { root: string; link: string; editable: boolean }) {
  useTitleObject("New model");
  const schema = useLoad<Schema>(`${root}/queries/schema`);
  const graph = useLoad<{ models: { path: string; folder: string }[] }>(
    `${root}/models/graph?drafts=true`,
  );
  const [reads] = useQueryValue("reads");
  // What it is written in, kept in the address so a reload or a shared link keeps it (POLISH-006).
  const [written, setWritten] = useQueryValue("language");
  const language: "sql" | "typescript" | "extract" =
    written === "typescript" ? "typescript" : written === "extract" ? "extract" : "sql";
  // An extract's source and table, in the address too (POLISH-006).
  const [sourceAsked, setSourceAsked] = useQueryValue("source");
  const [tableAsked, setTableAsked] = useQueryValue("table");
  const sourceReads = useSourceReads(
    root,
    language === "extract" ? sourceAsked || undefined : undefined,
  );
  const sourceTable = sourceReads.read.data?.items.find((one) => one.name === tableAsked);
  // Build › Pipelines' "New model here" names the folder (#405); `~` is the top level.
  const [inFolder] = useQueryValue("folder");
  const [folderChoice, setFolderChoice] = useState<string | undefined>(
    inFolder === null ? undefined : inFolder === "~" ? "" : inFolder,
  );
  const [newFolder, setNewFolder] = useState("");
  const [name, setName] = useState("");
  const [writeMode, setWriteMode] = useState<"replace" | "append" | "merge">("replace");
  const [table, setTable] = useState(reads ?? "");
  const [key, setKey] = useState("");
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);

  if (schema.error) return <ErrorState error={schema.error} onRetry={schema.reload} />;
  if (!schema.data) return <Loading what="the workspace's tables" />;
  const folders = [...new Set((graph.data?.models ?? []).map((one) => one.folder))]
    .filter(Boolean)
    .sort();
  const tables = schema.data.tables.filter((one) => one.inSql !== false);
  const chosen = tables.find((one) => one.name === table);
  const keyColumns = (chosen?.columns ?? []).filter(
    (column) => !["id", "created_at", "updated_at"].includes(column.name),
  );
  const folder =
    folderChoice === undefined
      ? (folders[0] ?? "")
      : folderChoice === "+new"
        ? newFolder.trim()
        : folderChoice;
  const path = folder ? `${folder}/${name.trim()}` : name.trim();
  const pathProblem =
    name.trim() === ""
      ? undefined
      : !MODEL_PATH.test(path)
        ? "Lowercase letters, digits, - and _, with / between folders."
        : undefined;
  const mayKeep = editable && schema.data.maySave !== false;
  // An extract is made once its source table is chosen: its columns come from what a worker read.
  const extractMissing =
    language === "extract"
      ? !sourceAsked
        ? "Choose a data source."
        : !tableAsked
          ? "Choose a table."
          : undefined
      : undefined;
  // A merge's key, for an extract: the table's own, or a column it copies that a key can be.
  const sourceKeys = (sourceTable?.columns ?? []).filter(
    (one) => one.type !== null && one.type !== "json",
  );

  const create = async () => {
    if (!mayKeep || busy || name.trim() === "" || pathProblem || extractMissing) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const body =
        language === "extract"
          ? starterExtract({
              source: sourceAsked ?? "",
              table: tableAsked ?? "",
              writeMode,
              key: writeMode === "merge" ? key || sourceTable?.key || sourceKeys[0]?.name : null,
              columns: sourceTable?.columns.map((one) => one.name),
            })
          : language === "typescript"
            ? starterCodeModel({ writeMode, reads: table || undefined })
            : starterModel({
                writeMode,
                reads: chosen,
                key: writeMode === "merge" ? key || undefined : undefined,
              });
      const made = await putDraft<{ schemaTaskId?: string }>(
        root,
        path,
        { ...MODEL, body: body as unknown as Record<string, unknown> },
        { create: true },
      );
      notify.success(`${path} is made as a draft.`);
      // A code model's output is being read from its code: the editor waits for it as it opens.
      navigate(
        `${link}/pipelines/edit/${path}${made.schemaTaskId ? `?reading=${encodeURIComponent(made.schemaTaskId)}` : ""}`,
      );
    } catch (error) {
      setProblem(takenText(error) ?? failureText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page
      title="New model"
      width="form"
      description="A model is one SELECT over the workspace's tables, code that yields rows, or a copy of a data source's table. Volvel writes its rows into the table it builds, at the model's path, and keeps that table current. It starts as a draft."
    >
      {mayKeep ? null : (
        <Notice tone="plain">
          {editable ? (
            <>
              Making a model takes <PermissionTo permission="resource:write" />. Ask whoever manages
              roles in this tenant.
            </>
          ) : (
            <>Models are written in a dev workspace and promoted to this one.</>
          )}
        </Notice>
      )}
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <fieldset disabled={!mayKeep} className="m-0 flex flex-col gap-4 border-0 p-0">
          <div className="flex flex-col gap-1">
            <SegmentedControl
              label="Written in"
              value={language}
              options={[
                { value: "sql", label: "SQL" },
                { value: "typescript", label: "Code" },
                { value: "extract", label: "Extract from a data source" },
              ]}
              onChange={(next) => setWritten(next === "sql" ? null : next)}
            />
            <p className="m-0 text-body-sm text-ink-muted">
              {language === "extract" ? (
                "A copy of one table of a data source, read by the tenant's worker, so SQL models can join it."
              ) : language === "typescript" ? (
                <>
                  TypeScript that yields rows, run on a worker: for rows that come from an outside
                  service, or that SQL cannot make. Writing code in the console takes{" "}
                  <PermissionTo permission="code:write" />.
                </>
              ) : (
                "One SELECT over the workspace's tables."
              )}
            </p>
          </div>
          <SelectField
            name="folder"
            label="Pipeline"
            hint="The folder it is in. The models of a folder are a pipeline."
            value={folderChoice ?? folders[0] ?? ""}
            options={[
              { value: "", label: "None: at the top" },
              ...folders.map((one) => ({ value: one, label: one })),
              { value: "+new", label: "A new folder…" },
            ]}
            onChange={setFolderChoice}
          />
          {folderChoice === "+new" ? (
            <TextField
              name="newFolder"
              label="Folder"
              placeholder="sales"
              value={newFolder}
              onChange={setNewFolder}
            />
          ) : null}
          <TextField
            name="name"
            label="Name"
            placeholder="daily_totals"
            value={name}
            hint={
              name.trim()
                ? `Its path, and its derived table's, is ${path}.`
                : "Its path is the folder and this name."
            }
            {...(pathProblem ? { error: pathProblem } : {})}
            onChange={setName}
          />
          {language === "extract" ? (
            <ExtractSourceFields
              link={link}
              reads={sourceReads}
              source={sourceAsked ?? ""}
              table={tableAsked ?? ""}
              readOnly={!mayKeep}
              onSource={(next) => {
                setSourceAsked(next || null);
                setTableAsked(null);
                setKey("");
              }}
              onTable={(_found, next) => {
                setTableAsked(next);
                setKey("");
                // Named after its table until a name is typed.
                if (name.trim() === "")
                  setName(
                    next
                      .toLowerCase()
                      .replace(/[^a-z0-9_-]+/g, "_")
                      .replace(/^[^a-z0-9]+/, ""),
                  );
              }}
            />
          ) : null}
          {language === "extract" ? null : (
            <SelectField
              name="reads"
              label="Reads"
              hint={
                language === "typescript"
                  ? "A table its code reads, with ctx.table. It can read more once it is made."
                  : "The table its SELECT starts from. It can read more once it is made."
              }
              value={table}
              options={[
                { value: "", label: "No table yet" },
                ...tables.map((one) => ({ value: one.name, label: one.name })),
                ...(table && !chosen ? [{ value: table, label: `${table} (not found)` }] : []),
              ]}
              onChange={(next) => {
                setTable(next);
                setKey("");
              }}
            />
          )}
          <SelectField
            name="writeMode"
            label="How it updates"
            value={writeMode}
            options={[
              { value: "replace", label: WRITE_MODE_TITLES.replace },
              { value: "append", label: WRITE_MODE_TITLES.append },
              { value: "merge", label: WRITE_MODE_TITLES.merge },
            ]}
            {...(language === "extract"
              ? {
                  hint: writeModeSentence(writeMode, {
                    copies: true,
                    key:
                      writeMode === "merge"
                        ? [key || sourceTable?.key || sourceKeys[0]?.name || ""].filter(Boolean)
                        : [],
                  }),
                }
              : {})}
            onChange={(next) => setWriteMode(next as typeof writeMode)}
          />
          {writeMode === "merge" && language === "extract" && sourceKeys.length > 0 ? (
            <SelectField
              name="key"
              label="Key"
              hint="The column that says which row a row is. It can read only new rows, by a column that says when a row changed, once it is made."
              value={key || sourceTable?.key || sourceKeys[0]?.name || ""}
              options={sourceKeys.map((column) => ({
                value: column.name,
                label: column.name === sourceTable?.key ? `${column.name} (its key)` : column.name,
              }))}
              onChange={setKey}
            />
          ) : null}
          {writeMode === "merge" && language === "typescript" ? (
            <p className="m-0 text-body-sm text-ink-muted">
              It merges on <code className="font-mono">day</code>, a field of the code it starts
              from. Choose its key in the editor once its output says its columns.
            </p>
          ) : null}
          {writeMode === "merge" && language === "sql" && chosen && keyColumns.length > 0 ? (
            <SelectField
              name="key"
              label="Key"
              hint="The column that says which row a row is. More can be added in the editor."
              value={key || keyColumns[0]?.name || ""}
              options={keyColumns.map((column) => ({ value: column.name, label: column.name }))}
              onChange={setKey}
            />
          ) : null}
          {problem ? <Notice tone="danger">{problem}</Notice> : null}
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              variant="primary"
              loading={busy}
              disabled={
                name.trim() === "" || pathProblem !== undefined || extractMissing !== undefined
              }
              {...(extractMissing ? { tooltip: extractMissing } : {})}
            >
              Make the model
            </Button>
            <Button type="button" onClick={() => history.back()}>
              Cancel
            </Button>
          </div>
        </fieldset>
      </form>
      {folderOf(path) && !folders.includes(folderOf(path)) && name.trim() ? (
        <p className="m-0 text-body-sm text-ink-muted">
          {folderOf(path)} is a new pipeline: this is its first model.
        </p>
      ) : null}
    </Page>
  );
}
