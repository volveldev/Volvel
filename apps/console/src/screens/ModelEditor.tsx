import { outputColumns } from "@volvel/manifest";
import {
  Button,
  MultiSelectField,
  Notice,
  SegmentedControl,
  SelectField,
  TextField,
} from "@volvel/ui";
import { Save } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, useLoad } from "../api.ts";
import { failureText, notify, takenText } from "../ask.tsx";
import type { CodeEditorHandle, Marker } from "../editor/CodeEditor.tsx";
import { CodeProblemList } from "../editor/CodeProblems.tsx";
import { plainEditorOnly } from "../editor/plain.ts";
import { PermissionTo } from "../kit/Can.tsx";
import { DraftClash } from "../kit/DraftClash.tsx";
import { type DraftRead, putDraft, readDraft } from "../kit/draftApi.ts";
import { useDraftSave } from "../kit/draftSave.ts";
import { useHistory } from "../kit/history.ts";
import { keysOf, useShortcut } from "../kit/keys.ts";
import { ErrorState, Loading } from "../kit/LoadState.tsx";
import { SectionLabel } from "../kit/layout.tsx";
import {
  keptInRepositoryNotice,
  type OwnedIn,
  ownedIn,
  takingOverKeptNotice,
} from "../kit/ownership.ts";
import { writeModeSentence } from "../kit/pipelines.tsx";
import { DraftPresence } from "../kit/presence.tsx";
import { APPLIED_LABEL, ApplyingNotice, useProposalApplier } from "../kit/proposals.tsx";
import { RemoveDraftButton } from "../kit/RemoveDraftButton.tsx";
import { SchemaReading } from "../kit/SchemaReading.tsx";
import {
  insertAtCursor,
  TableBrowser,
  WorkbenchFrame,
  type WorkbenchSchema,
} from "../kit/SqlWorkbench.tsx";
import { DraftMark, OwnershipTag } from "../kit/status.tsx";
import { useTitleObject } from "../kit/title.ts";
import { UndoRedo } from "../kit/UndoRedo.tsx";
import { Page } from "../ListScreen.tsx";
import { CodePreview, useCodePreview } from "../pipelines/CodePreview.tsx";
import {
  ExtractColumnFields,
  ExtractPreview,
  ExtractSourceFields,
  FindingNotice,
  type ReadTableOfSource,
  useExtractPreview,
  useSourceReads,
} from "../pipelines/ExtractEditor.tsx";
import { BackfillButton } from "../pipelines/ModelBackfill.tsx";
import { ModelPreview, previewLimit, usePreview } from "../pipelines/ModelPreview.tsx";
import { type KnownColumn, ModelSettings } from "../pipelines/ModelSettings.tsx";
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
import { navigate, useNavigationGuard, useQueryValue, useUrlParam } from "../router.tsx";
import { useTaskEnd } from "../tasks.ts";
import { type LimitsBody, LimitsFields, useCodeChoices } from "./CodeSettings.tsx";
import { RepositorySource } from "./RepositorySource.tsx";
import { ResourceIdentity } from "./ResourceIdentity.tsx";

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
  const [view, setView] = useUrlParam<"sql" | "source">("view", "sql");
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
      if (newest) {
        notify.success(`${path} is saved as a draft. It is checked again when it is deployed.`, {
          link: { label: "Review and deploy", href: `${link}/release` },
        });
      }
      void load(false);
    },
    failed: (error) => notify.error(error),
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
    if (readOnly || !ready) return;
    await keep.save(true);
  };
  useShortcut("save", () => void save(), { enabled: !readOnly });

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

  // ----- The Source view: the file, written by the manifest's writer, loaded when first shown. -----
  const [source, setSource] = useState<{ name: string; text: string; markers: Marker[] }>();
  useEffect(() => {
    if (view !== "source") return;
    let current = true;
    void import("../pipelines/modelSource.ts").then(({ modelFile, fileMarkers }) => {
      if (!current) return;
      const file = modelFile(path, JSON.parse(asked) as ModelBody, {
        key: deployed?.key,
        title: deployed?.title,
      });
      setSource({ ...file, markers: fileMarkers(file.name, file.text, problems) });
    });
    return () => {
      current = false;
    };
  }, [view, asked, path, deployed?.key, deployed?.title, problems]);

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
    void preview.run(
      sql,
      { limit, mergeKey: body.writeMode === "merge" ? body.mergeKey : undefined },
      show,
    );
  };

  if (loadError) return <ErrorState error={loadError as Error} onRetry={() => void load()} />;
  if (schema.error) return <ErrorState error={schema.error} onRetry={schema.reload} />;
  if (opened === "missing") {
    return (
      <Page title="Model" description="">
        <Notice tone="attention">
          There is no model at {path}. It was discarded or removed, or the address is wrong.
        </Notice>
        {/* Offered as the editor's Save is: with resource:write (#494). */}
        {editable && schema.data?.maySave === true ? (
          <div>
            <Button onClick={() => navigate(`${link}/pipelines/new`)}>New model</Button>
          </div>
        ) : null}
      </Page>
    );
  }
  if (!opened || !schema.data) return <Loading what="the model" />;
  const maySql = schema.data.maySql;
  const tableNames = [
    ...schema.data.tables.filter((table) => table.inSql !== false).map((table) => table.name),
    ...(graph.data?.models ?? []).map((one) => one.path),
  ].filter((one, at, all) => all.indexOf(one) === at && one !== path);

  return (
    <Page
      title={path}
      mono
      description={
        code
          ? "A code model is TypeScript that yields rows, run on a worker. Volvel checks each row against its output and writes them into the table it builds, its derived table, at the same path. A folder of models is a pipeline."
          : extracting
            ? "An extract copies a table of a data source into the table it builds, its derived table, at the same path, so SQL models can join it. The tenant's worker reads the source; Volvel writes the rows. A folder of models is a pipeline."
            : "A model is one SELECT over the workspace's tables, and how its rows are written into the table it builds, its derived table, at the same path. A folder of models is a pipeline."
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex min-w-0 flex-[1_1_12rem] flex-wrap items-center gap-2">
          <DraftMark draft={draftState} />
          <OwnershipTag place={place} />
          <DraftPresence root={root} path={path} editing={!readOnly} noun="model" />
        </span>
        {readOnly ? null : <UndoRedo history={history} />}
        {maySave && !kept ? (
          <ResourceIdentity
            root={root}
            link={link}
            row={{ path, kind: MODEL.kind, ownership: deployed?.ownership ?? "ui" }}
            label="Rename"
            unsaved={keep.dirty}
            removing={removing}
            onDone={(next) => {
              if (next !== path) navigate(`${link}/pipelines/edit/${next}`);
              else void load();
            }}
          />
        ) : null}
        {maySave ? (
          <RemoveDraftButton
            root={root}
            kind={MODEL.kind}
            path={path}
            noun="model"
            size="small"
            then="Its derived table and its rows stay, as every table's do."
            state={
              removing ? "removed" : draft ? "draft" : fromCode || kept ? "repository" : "deployed"
            }
            onDone={(did) => {
              if (did === "discarded" && !deployed) {
                navigate(`${link}/pipelines`, { replace: true });
                return;
              }
              void load();
            }}
          />
        ) : null}
        {/* Backfills what is deployed, so it is offered whatever the draft says (#530). */}
        {deployed && !removing ? <BackfillButton root={root} link={link} path={path} /> : null}
        {readOnly ? null : (
          <Button
            size="small"
            variant="primary"
            loading={keep.saving}
            disabled={!keep.dirty && draft !== undefined}
            onClick={() => void save()}
            keys={keysOf("save")}
          >
            <Save aria-hidden="true" size={14} /> Save
          </Button>
        )}
      </div>

      {kept && maySave ? (
        <Notice
          tone="attention"
          action={
            <Button size="small" onClick={() => setTakingOver(true)}>
              Take it over
            </Button>
          }
        >
          {keptInRepositoryNotice("model")}
        </Notice>
      ) : place === "repository" && !fromCode && maySave && !removing ? (
        <Notice tone="attention">{takingOverKeptNotice("model")}</Notice>
      ) : fromCode ? (
        <Notice tone="plain">
          This model lives in the repository. Change it there and deploy: the console shows it as it
          is deployed.
        </Notice>
      ) : !editable ? (
        <Notice tone="plain">
          Models are written in a dev workspace and promoted to this one, so they are not changed
          here.
        </Notice>
      ) : !maySave ? (
        <Notice tone="plain">
          You can read this model but not change it: that takes{" "}
          <PermissionTo permission="resource:write" />. Ask whoever manages roles in this tenant.
        </Notice>
      ) : null}
      {removing ? (
        <Notice tone="attention">
          This model is removed in your drafts. Nothing changes until that draft is deployed. What
          is shown is what is deployed now.
        </Notice>
      ) : null}
      {keep.clashed ? (
        <DraftClash what="model" mine={() => body.sql} onTake={() => load()} />
      ) : null}
      {check?.finding ? <FindingNotice finding={check.finding} link={link} /> : null}

      {/* The workbench's table browser, the one Queries has (#674, POLISH-002). A name goes into
          the SQL; a code model or an extract has no SQL to put it in, and reads it from here. */}
      <WorkbenchFrame
        sticky
        browser={
          <TableBrowser
            root={root}
            link={link}
            schema={schema}
            leaveOut={path}
            {...(code || extracting || readOnly || view !== "sql"
              ? {}
              : {
                  onInsert: (name: string) =>
                    insertAtCursor(sqlEditor, name, latest.current.sql ?? "", changeSql),
                })}
          />
        }
      >
        <div className="relative flex min-w-0 flex-col gap-5 lg:ps-4 xl:flex-row xl:items-start">
          <ApplyingNotice applying={applying} />
          <div className="flex min-w-0 flex-1 flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                label="Show"
                size="small"
                value={view}
                options={[
                  { value: "sql", label: code ? "Code" : extracting ? "Extract" : "SQL" },
                  { value: "source", label: "Source" },
                ]}
                onChange={(next) => setView(next)}
              />
              <CheckLine check={check} failed={checkFailed} />
            </div>
            {code ? (
              <div className={view === "sql" ? "flex flex-col gap-2" : "hidden"}>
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
                      height="24rem"
                      onMarkers={setCodeMarkers}
                      onRun={readOnly ? undefined : () => startCodePreview.current()}
                      onSave={readOnly ? undefined : () => void save()}
                      reveal={reveal}
                    />
                  </Suspense>
                ) : (
                  // Kept in the repository: its code is in the bundle, read-only here.
                  <RepositorySource root={root} path={path} />
                )}
                <SchemaReading
                  waiting={describing.waiting}
                  slow={describing.slow}
                  failed={readingFailed}
                />
                {codeMarkers.length > 0 ? (
                  <section aria-label="Problems in the code" className="flex flex-col gap-1">
                    <CodeProblemList
                      markers={codeMarkers}
                      build={[]}
                      onShow={(line, column) => setReveal({ line, column, at: Date.now() })}
                    />
                  </section>
                ) : null}
              </div>
            ) : null}
            {extracting && body.extract ? (
              <div className={view === "sql" ? "flex min-w-0 flex-col gap-5" : "hidden"}>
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
            ) : null}
            {code || extracting ? null : (
              <div className={view === "sql" ? "" : "hidden"}>
                <Suspense fallback={<Loading />}>
                  <CodeEditor
                    label={`SQL of ${path}`}
                    handle={sqlEditor}
                    language="sql"
                    path={`models/${path}.sql`}
                    value={sql}
                    onChange={changeSql}
                    readOnly={readOnly}
                    height="18rem"
                    problems={sqlMarkers}
                    onRun={runPreview}
                    onSave={() => void save()}
                    reveal={reveal}
                  />
                </Suspense>
              </div>
            )}
            {view === "source" ? (
              <div className="flex flex-col gap-2">
                <p className="m-0 text-body-sm text-ink-muted">
                  The file as it is committed to the repository
                  {source ? (
                    <>
                      , at <code className="font-mono text-code">platform/{source.name}</code>
                    </>
                  ) : null}
                  {code ? (
                    <>
                      , beside its code in{" "}
                      <code className="font-mono text-code">{path}.model.ts</code>. Every setting of
                      the drawer is in it. Change it in the code and the drawer.
                    </>
                  ) : extracting ? (
                    ". Every setting of the extract and the drawer is in it. Change it there."
                  ) : (
                    ". Every setting of the drawer is in it. Change it in the SQL and the drawer."
                  )}
                </p>
                {source ? (
                  <Suspense fallback={<Loading />}>
                    <CodeEditor
                      label={`File of ${path}`}
                      language="yaml"
                      path={`models/${path}.model.yaml`}
                      value={source.text}
                      readOnly
                      height="18rem"
                      problems={source.markers}
                    />
                  </Suspense>
                ) : (
                  <Loading what="the file" />
                )}
              </div>
            ) : null}
            <ProblemList problems={problems} onShow={show} onUse={readOnly ? undefined : putName} />
            {code ? (
              // Shown to whoever may edit the model, as saving its draft is (decision 0017 §8).
              readOnly ? null : (
                <section className="flex flex-col gap-2">
                  <SectionLabel>Preview</SectionLabel>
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
                </section>
              )
            ) : extracting && body.extract ? (
              <section className="flex flex-col gap-2">
                <SectionLabel>Preview</SectionLabel>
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
                          : !sourceReads.read.data.items.some(
                                (one) => one.name === body.extract?.table,
                              )
                            ? "Read the source's tables to preview this one."
                            : undefined
                  }
                />
              </section>
            ) : (
              <section className="flex flex-col gap-2">
                <SectionLabel>Preview</SectionLabel>
                <ModelPreview
                  preview={preview}
                  sql={sql}
                  mergeKey={body.mergeKey}
                  writeMode={body.writeMode ?? "replace"}
                  limits={check?.preview}
                  maySql={maySql}
                  onPlace={show}
                />
              </section>
            )}
          </div>
          <aside
            aria-label="The model's settings"
            className="flex w-full shrink-0 flex-col gap-5 xl:w-80"
          >
            <ModelSettings
              root={root}
              link={link}
              path={path}
              body={body}
              deployed={deployed?.body}
              change={change}
              readOnly={readOnly}
              columns={code ? codeColumns : extracting ? extractColumns : columns}
              extract={
                extracting && body.extract
                  ? { source: body.extract.source, table: body.extract.table }
                  : undefined
              }
              tables={tableNames}
              inputs={check?.inputs}
              problems={problems.filter((problem) => !inSql(problem))}
              onReveal={show}
              version={version}
              isNew={!deployed}
              drafted={!deployed || draft !== undefined || keep.dirty}
              code={
                code
                  ? {
                      reads: (
                        <MultiSelectField
                          label="Tables its code reads"
                          hint="Its inputs on the graph: it runs after the models it reads, and ctx.table reads only these."
                          value={body.reads ?? []}
                          options={[
                            ...tableNames.map((name) => ({ value: name, label: name })),
                            ...(body.reads ?? [])
                              .filter((name) => !tableNames.includes(name))
                              .map((name) => ({ value: name, label: `${name} (not found)` })),
                          ]}
                          disabled={readOnly}
                          placeholder="None"
                          onChange={(next) =>
                            change({ reads: next }, "the change to what it reads")
                          }
                        />
                      ),
                      runsOn: (
                        <CodeRunsOn
                          root={root}
                          body={body}
                          readOnly={readOnly}
                          problems={problems}
                          change={(next) =>
                            change(next as ModelChange, "the change to how it runs", "runs")
                          }
                        />
                      ),
                    }
                  : undefined
              }
            />
          </aside>
        </div>
      </WorkbenchFrame>
    </Page>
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
  return (
    <span
      aria-live="polite"
      data-check={n === 0 ? "passes" : "fails"}
      className={`text-body-sm ${n === 0 ? "text-success" : "text-danger"}`}
    >
      {n === 0
        ? "Passes the checks a deploy runs."
        : `${n} ${n === 1 ? "problem" : "problems"} a deploy would refuse.`}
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
            label="Write mode"
            value={writeMode}
            options={[
              { value: "replace", label: "Replace all rows" },
              { value: "append", label: "Add rows" },
              { value: "merge", label: "Merge on a key" },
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
