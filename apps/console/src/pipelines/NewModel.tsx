/**
 * A new model (#678, board 04): three cards for what it is made from, SQL, Code or Copy a table,
 * then its name in a pipeline. Reads come from the SQL, and how it updates waits until there are
 * rows to look at: a SQL or code model starts as "Rebuild the whole table". Copy a table picks one
 * of a data source's tables from a list with their rows, and the copy mode that suits it is chosen
 * already, with why (#672). Queries' Save ▾ offers Save as a model (`SaveAsModelDialog`).
 *
 * The dialog opens in place over the page (`openNewModel`), and its old address
 * (`pipelines/new?…`) opens it over the page it came from. It is not kept in the address: a
 * reload closes it, and nothing is made until Create draft and open.
 */
import { sourceConnectorTitle } from "@volvel/manifest";
import { Button, Dialog, Menu, Notice, SegmentedControl, SelectField } from "@volvel/ui";
import { ChevronDown, Code, Database, File, Workflow } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { api, useLoad } from "../api.ts";
import { failureText, notify, takenText } from "../ask.tsx";
import { PermissionTo } from "../kit/Can.tsx";
import { putDraft } from "../kit/draftApi.ts";
import { Loading } from "../kit/LoadState.tsx";
import { formConnector } from "../kit/SourceForm.tsx";
import { SourceTableRadios } from "../kit/SourceTableList.tsx";
import { Code as CodeName } from "../kit/status.tsx";
import { Link, navigate, TEXT_LINK } from "../router.tsx";
import {
  type ReadTableOfSource,
  ReadTablesButton,
  SourceReadState,
  useSourceReads,
} from "./ExtractEditor.tsx";
import { MODEL, type ModelBody, type ModelInputRead } from "./model.ts";
import {
  byName,
  type CopyMode,
  changedRowsOffer,
  closeNewModel,
  copyBody,
  copyKeys,
  guessPipeline,
  modelPath,
  modelsRead,
  type NewModelGraph,
  type NewModelKind,
  type NewModelStart,
  nameFromQuery,
  nameFromTable,
  nameProblem,
  type PipelineChoice,
  pipelineOfChoice,
  pipelineProblem,
  pipelinesOf,
  startingBody,
  startingSource,
  useNewModelRequest,
} from "./newModel.ts";

/** Where the editor of a model just made opens, waiting for its output when its code is read. */
const editorOf = (link: string, path: string, reading?: string) =>
  `${link}/pipelines/edit/${path}${reading ? `?reading=${encodeURIComponent(reading)}` : ""}`;

/** The three cards, in the board's order and words (decision 6: TypeScript only). */
const KINDS: { kind: NewModelKind; title: string; says: string; icon: ReactNode }[] = [
  {
    kind: "sql",
    title: "SQL",
    says: "A SELECT over this workspace's tables.",
    icon: <Code aria-hidden="true" size={16} />,
  },
  {
    kind: "code",
    title: "Code",
    says: "TypeScript that yields rows.",
    icon: <File aria-hidden="true" size={16} />,
  },
  {
    kind: "copy",
    title: "Copy a table",
    says: "From a data source, so SQL can join it.",
    icon: <Database aria-hidden="true" size={16} />,
  },
];

/**
 * New model, over whatever page is open in the workspace: mounted once by the workspace's screens,
 * and opened by `openNewModel`. Each opening starts afresh.
 */
export function NewModelHost({
  root,
  link,
  editable,
}: {
  root: string;
  link: string;
  editable: boolean;
}) {
  const request = useNewModelRequest();
  // The last request stays drawn while the dialog leaves, so it is seen to go.
  const shown = useRef(request);
  if (request) shown.current = request;
  const start = shown.current;
  if (!start) return null;
  return (
    <NewModelDialog
      key={start.at}
      open={request !== undefined}
      root={root}
      link={link}
      editable={editable}
      start={start}
      onClose={closeNewModel}
    />
  );
}

/** A row of three kind cards: a radio group, the arrow keys move between them, Enter chooses. */
function KindCards({
  kind,
  onKind,
  onChosen,
  mayCode,
}: {
  kind: NewModelKind;
  onKind: (kind: NewModelKind) => void;
  /** Enter on a card: it is chosen, and the name is next. */
  onChosen: () => void;
  mayCode: boolean;
}) {
  const group = useRef<HTMLDivElement>(null);
  const offered = KINDS.filter((one) => one.kind !== "code" || mayCode).map((one) => one.kind);
  const keyDown = (event: KeyboardEvent<HTMLButtonElement>, at: NewModelKind) => {
    if (event.key === "Enter") {
      event.preventDefault();
      onKind(at);
      onChosen();
      return;
    }
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (step === 0) return;
    event.preventDefault();
    const index = offered.indexOf(at);
    const next = offered[(index + step + offered.length) % offered.length] ?? at;
    onKind(next);
    group.current?.querySelector<HTMLElement>(`[data-kind="${next}"]`)?.focus();
  };
  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label="What it is made from"
      className="grid grid-cols-1 gap-2 sm:grid-cols-3"
    >
      {KINDS.map((one) => {
        const on = one.kind === kind;
        const refused = one.kind === "code" && !mayCode;
        return (
          // biome-ignore lint/a11y/useSemanticElements: a card with an icon, a title and a line, which a native radio cannot hold
          <button
            key={one.kind}
            type="button"
            role="radio"
            aria-checked={on}
            data-kind={one.kind}
            disabled={refused}
            tabIndex={on ? 0 : -1}
            {...(on ? { "data-autofocus": "" } : {})}
            onClick={() => onKind(one.kind)}
            onKeyDown={(event) => keyDown(event, one.kind)}
            className={`flex min-w-0 flex-col items-start gap-1 rounded-panel border p-3 text-left disabled:cursor-not-allowed disabled:opacity-60 ${
              on
                ? "border-action bg-action-soft shadow-[0_0_0_1px_var(--vx-action)]"
                : "border-line-control hover:border-line-button hover:bg-hover"
            }`}
          >
            <span className={on ? "text-action" : "text-ink-muted"}>{one.icon}</span>
            <span className="font-medium text-ink">{one.title}</span>
            <span className="text-meta text-ink-muted">
              {refused ? (
                <>
                  Writing code here takes <PermissionTo permission="code:write" />.
                </>
              ) : (
                one.says
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * A model's name, with its pipeline drawn before it and not typed (board 04): `vetbase/`
 * `weekly_visits`. The error says the fix (F6).
 */
export function ModelNameField({
  pipeline,
  value,
  onChange,
  error,
  disabled = false,
  inputRef,
}: {
  pipeline: string | undefined;
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  disabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={`${id}-name`} className="font-medium text-body-sm text-ink">
        Name
      </label>
      <div
        className={`flex h-control min-w-0 items-center rounded-control border bg-field font-mono text-code focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-action ${
          error ? "border-danger" : "border-line-control"
        }`}
      >
        {pipeline ? (
          <span
            aria-hidden="true"
            className="max-w-[50%] shrink-0 truncate pl-3 text-ink-muted"
            title={`${pipeline}/`}
          >
            {pipeline}/
          </span>
        ) : null}
        <input
          id={`${id}-name`}
          ref={inputRef}
          name="name"
          value={value}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          {...(pipeline ? { "aria-description": `In ${pipeline}` } : {})}
          onChange={(event) => onChange(event.currentTarget.value)}
          className={`h-full min-w-0 flex-1 appearance-none bg-transparent pr-3 text-ink outline-none! placeholder:text-ink-muted/70 focus-visible:outline-none! disabled:opacity-60 ${
            pipeline ? "pl-1" : "pl-3"
          }`}
        />
      </div>
      {error ? (
        <p id={`${id}-error`} role="alert" className="m-0 text-body-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** A new pipeline's name, typed in the dialog (#668: a name only). */
function NewPipelineField({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (value: string) => void;
  error: string | undefined;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="font-medium text-body-sm text-ink">
        New pipeline
      </label>
      <input
        id={id}
        name="pipeline"
        value={value}
        autoComplete="off"
        spellCheck={false}
        placeholder="sales"
        aria-invalid={error ? true : undefined}
        onChange={(event) => onChange(event.currentTarget.value)}
        className={`h-control w-full rounded-control border bg-field px-3 font-mono text-code text-ink placeholder:text-ink-muted/70 ${
          error ? "border-danger" : "border-line-control"
        }`}
      />
      {error ? (
        <p role="alert" className="m-0 text-body-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** The one note of a dialog: what Create makes, in at most two lines. */
function DialogNote({ children }: { children: ReactNode }) {
  return (
    <p className="m-0 rounded-control border border-line bg-sunken/40 px-3 py-2 text-body-sm text-ink-muted">
      {children}
    </p>
  );
}

/**
 * The pipeline the model is in, at the dialog's foot: `In vetbase · change`, or a way to pick one
 * when it was opened from the top. The list offers each pipeline, the top level ("Not in a
 * pipeline", #687 item 9) and New pipeline…; never a folder (decision 8).
 */
function PipelinePick({
  choice,
  pipelines,
  onChoose,
  error,
}: {
  choice: PipelineChoice | undefined;
  pipelines: readonly string[];
  onChoose: (choice: PipelineChoice) => void;
  error: string | undefined;
}) {
  const at = choice && "pipeline" in choice ? choice.pipeline : undefined;
  const items = [
    ...pipelines.map((path) => ({
      label: path,
      current: at === path,
      onSelect: () => onChoose({ pipeline: path }),
    })),
    {
      label: "Not in a pipeline",
      current: at === "",
      separated: pipelines.length > 0,
      onSelect: () => onChoose({ pipeline: "" }),
    },
    {
      label: "New pipeline…",
      current: choice !== undefined && "newPipeline" in choice,
      onSelect: () => onChoose({ newPipeline: "" }),
    },
  ];
  const named = pipelineOfChoice(choice);
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-body-sm">
      <Workflow aria-hidden="true" size={14} className="shrink-0 text-ink-muted" />
      {choice === undefined ? (
        <Menu
          label={
            <span className="inline-flex items-center gap-1">
              Select a pipeline <ChevronDown aria-hidden="true" size={14} />
            </span>
          }
          ariaLabel="Select a pipeline"
          triggerClassName="inline-flex h-7 items-center rounded-control border border-line-control px-2 text-ink hover:bg-hover"
          items={items}
        />
      ) : (
        <>
          <span className="text-ink-muted">{named ? "In" : ""}</span>
          <span className="min-w-0 truncate font-medium text-ink">
            {named || ("newPipeline" in choice ? "a new pipeline" : "Not in a pipeline")}
          </span>
          <span aria-hidden="true" className="text-ink-muted">
            ·
          </span>
          <Menu
            label="change"
            ariaLabel="Change the pipeline"
            triggerClassName={`${TEXT_LINK} rounded-control`}
            items={items}
          />
        </>
      )}
      {error ? (
        <span role="alert" className="basis-full text-danger">
          {error}
        </span>
      ) : null}
    </span>
  );
}

/** What the dialog is told of a data source. */
interface SourceRow {
  path: string;
  description: string;
  defined: boolean;
  bound: boolean;
  connector?: string | null;
  declaredConnector?: string | null;
  readBy?: { pool: string | null } | undefined;
  health?: { ok: boolean; problem: string | null } | null;
}

/** "Postgres, read by the tenant's worker": what the source is, and who reads it for an extract. */
const sourceLine = (row: SourceRow) =>
  `${sourceConnectorTitle(formConnector(row as Parameters<typeof formConnector>[0]))}, read by ${
    row.readBy?.pool ? `a worker of the "${row.readBy.pool}" pool` : "the tenant's worker"
  }`;

/**
 * New model, one dialog for SQL, Code and Copy a table (board 04). Nothing is made until Create
 * draft and open, which makes a draft that passes the checks and opens it in the editor.
 */
function NewModelDialog({
  open,
  root,
  link,
  editable,
  start,
  onClose,
}: {
  open: boolean;
  root: string;
  link: string;
  editable: boolean;
  start: NewModelStart;
  onClose: () => void;
}) {
  // What the member may do here, asked as the editors ask it. Until the answer is in, nothing is
  // grayed: a card refused and then offered would jump, and the server decides again.
  const asked = useLoad<{ allowed?: string[] }>(
    `${root}/allowed?permissions=resource:write,code:write`,
  );
  const may = (permission: string) =>
    !Array.isArray(asked.data?.allowed) || asked.data.allowed.includes(permission);
  const mayKeep = editable && may("resource:write");
  const mayCode = may("code:write");
  const graph = useLoad<NewModelGraph>(`${root}/models/graph?drafts=true`);
  const pipelines = useMemo(() => pipelinesOf(graph.data), [graph.data]);
  const taken = useMemo(
    () => new Set((graph.data?.models ?? []).map((one) => one.path)),
    [graph.data],
  );
  // A SQL model opened from a table starts from that table's columns.
  const schema = useLoad<{ tables: { name: string; columns: { name: string }[] }[] }>(
    start.reads ? `${root}/queries/schema` : null,
  );
  const readsTable = schema.data?.tables.find((one) => one.name === start.reads);

  const [kind, setKind] = useState<NewModelKind>(start.kind ?? "sql");
  const [choice, setChoice] = useState<PipelineChoice | undefined>(
    start.pipeline === undefined ? undefined : { pipeline: start.pipeline },
  );
  const [name, setName] = useState("");
  // The name follows the chosen table until it is typed.
  const [named, setNamed] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ on: "name" | "other"; text: string }>();
  const nameInput = useRef<HTMLInputElement>(null);

  // Copy a table: its source, its table and how each run copies it.
  const sources = useLoad<{ items: SourceRow[] }>(`${root}/data-source-bindings`);
  const offered = (sources.data?.items ?? []).filter((one) => one.defined || one.bound);
  const [sourceChosen, setSourceChosen] = useState<string>();
  const pipeline = pipelineOfChoice(choice);
  const source =
    sourceChosen ??
    (sources.data ? startingSource(offered, graph.data, pipeline, start.source) : undefined);
  const reads = useSourceReads(root, kind === "copy" ? source : undefined);
  const [table, setTable] = useState<string>();
  const [copyChosen, setCopyChosen] = useState<CopyMode>();
  const tables = byName(reads.read.data?.items ?? []);
  const chosenTable: ReadTableOfSource | undefined = tables.find((one) => one.name === table);
  const changedOffer = changedRowsOffer(chosenTable);
  const copy: CopyMode =
    copyChosen === "changed" && changedOffer.ok
      ? "changed"
      : copyChosen === "whole"
        ? "whole"
        : chosenTable?.suggestion?.copy === "changed"
          ? "changed"
          : "whole";

  const newPipeline = choice !== undefined && "newPipeline" in choice ? choice.newPipeline : null;
  const pipelineError =
    newPipeline !== null
      ? pipelineProblem(newPipeline, pipelines, tried)
      : choice === undefined && tried
        ? "Select a pipeline, or Not in a pipeline."
        : undefined;
  const nameError =
    (failed?.on === "name" ? failed.text : undefined) ??
    nameProblem(pipeline ?? "", name, taken, tried);
  const path = modelPath(pipeline ?? "", name);
  const copyMissing =
    kind === "copy"
      ? !source
        ? "Choose a data source."
        : !table
          ? "Choose a table."
          : undefined
      : undefined;

  const pickTable = (next: string) => {
    setTable(next);
    setCopyChosen(undefined);
    setFailed(undefined);
    if (!named) setName(nameFromTable(next));
  };

  const create = async () => {
    setTried(true);
    if (!mayKeep || busy) return;
    if (choice === undefined || pipelineProblem(newPipeline ?? "x", pipelines, true)) return;
    if (nameProblem(pipeline ?? "", name, taken, true) || copyMissing) return;
    if (kind === "code" && !mayCode) return;
    setBusy(true);
    setFailed(undefined);
    try {
      const body: ModelBody =
        kind === "copy" && chosenTable && source
          ? copyBody({ source, table: chosenTable, copy })
          : startingBody(kind === "code" ? "code" : "sql", readsTable);
      const made = await putDraft<{ schemaTaskId?: string }>(
        root,
        path,
        { ...MODEL, body: body as unknown as Record<string, unknown> },
        { create: true },
      );
      notify.success(`${path} is made as a draft.`);
      onClose();
      // A code model's output is being read from its code: the editor waits for it as it opens.
      navigate(editorOf(link, path, made.schemaTaskId));
    } catch (error) {
      const onName = takenText(error);
      setFailed(onName ? { on: "name", text: onName } : { on: "other", text: failureText(error) });
    } finally {
      setBusy(false);
    }
  };

  const title = pipeline ? `New model in ${pipeline}` : "New model";
  const chosenSource = offered.find((one) => one.path === source);
  const sourceItems = offered.map((one) => ({
    label: one.path,
    current: one.path === source,
    disabled: !one.bound,
    ...(one.bound ? {} : { description: "Not set up in this workspace" }),
    onSelect: () => {
      setSourceChosen(one.path);
      setTable(undefined);
      setCopyChosen(undefined);
      if (!named) setName("");
    },
  }));

  const copyPart = (() => {
    if (kind !== "copy") return null;
    if (sources.error) {
      return (
        <Notice tone={sources.error.status === 403 ? "plain" : "danger"}>
          {sources.error.status === 403 ? (
            <>
              Copying a table takes <PermissionTo permission="data_source:read" />.
            </>
          ) : (
            <>The data sources could not be read: {sources.error.message}</>
          )}
        </Notice>
      );
    }
    if (!sources.data) return <Loading what="the data sources" />;
    if (!offered.some((one) => one.bound)) {
      return (
        <p className="m-0 text-body-sm text-ink-muted">
          No data source is set up in this workspace.{" "}
          <Link to={`${link}/sources`} className={TEXT_LINK}>
            Set one up on Data sources
          </Link>
          .
        </p>
      );
    }
    const data = reads.read.data;
    const head = chosenSource ? (
      <>
        <Database aria-hidden="true" size={14} className="shrink-0 text-ink-muted" />
        <span className="font-medium text-ink">{chosenSource.path}</span>
        <span className="min-w-[12rem] flex-1 text-ink-muted">· {sourceLine(chosenSource)}</span>
        {/* A worker may have read only some of its tables (a deploy reads those its extracts copy). */}
        {data && data.items.length > 0 ? (
          <button
            type="button"
            className={`${TEXT_LINK} rounded-control disabled:opacity-60`}
            disabled={reads.reading}
            onClick={() => void reads.readAgain()}
          >
            {reads.reading ? "reading…" : "read again"}
          </button>
        ) : null}
        <Menu
          label="change"
          ariaLabel="Change the data source"
          align="end"
          triggerClassName={`${TEXT_LINK} rounded-control`}
          items={sourceItems}
        />
      </>
    ) : null;
    return (
      <div className="flex min-w-0 flex-col gap-2">
        <span className="font-medium text-body-sm text-ink">Table to copy</span>
        {reads.read.error ? (
          <>
            {head ? (
              <div className="flex flex-wrap items-center gap-2 text-body-sm">{head}</div>
            ) : null}
            <Notice
              tone="danger"
              action={<Button onClick={() => void reads.read.reload()}>Try again</Button>}
            >
              What a worker read of {source} could not be shown: {reads.read.error.message}
            </Notice>
          </>
        ) : !data ? (
          <Loading what={`the tables of ${source}`} />
        ) : (
          <>
            {source ? <SourceReadState link={link} reads={reads} source={source} /> : null}
            {tables.length === 0 && !reads.reading ? (
              <div className="flex min-w-0 flex-col gap-2 rounded-control border border-line p-3">
                {head ? <div className="flex flex-wrap items-center gap-2">{head}</div> : null}
                <p className="m-0 text-body-sm text-ink-muted">
                  {data.gone.length > 0
                    ? `${source} has no tables, as a worker last read it.`
                    : `No worker has read the tables of ${source} yet.`}
                </p>
                <span>
                  <ReadTablesButton reads={reads} read={data.gone.length > 0} />
                </span>
              </div>
            ) : (
              <SourceTableRadios
                label={`Tables of ${source}`}
                className="max-h-56"
                head={head}
                tables={tables.map((one) => ({
                  name: one.name,
                  rows: one.rows,
                  key: one.key,
                  changes: one.changes,
                }))}
                chosen={table}
                onChoose={pickTable}
              />
            )}
          </>
        )}
      </div>
    );
  })();

  const copyMode =
    kind === "copy" && chosenTable ? (
      <div className="flex min-w-0 flex-col gap-1.5">
        <span id="each-run-copies" className="font-medium text-body-sm text-ink">
          Each run copies
        </span>
        <div className="[&>fieldset]:grid [&>fieldset]:w-full [&>fieldset]:grid-cols-2">
          <SegmentedControl<CopyMode>
            label="Each run copies"
            value={copy}
            options={[
              { value: "changed", label: "Only changed rows", disabled: !changedOffer.ok },
              { value: "whole", label: "The whole table" },
            ]}
            onChange={setCopyChosen}
          />
        </div>
        <p className="m-0 text-meta text-ink-muted" data-copy-reason="">
          {copy === "changed" || chosenTable.suggestion?.copy !== "changed"
            ? (changedOffer.reason ?? chosenTable.suggestion?.reason)
            : "Each run copies every row again, and the table is rebuilt from them."}
        </p>
      </div>
    ) : null;

  // Until a pipeline is picked, the table is said without one: "…/weekly_visits".
  const pathWords =
    choice === undefined
      ? `…/${name.trim() || "…"}`
      : name.trim()
        ? path
        : pipeline
          ? `${pipeline}/…`
          : "…";
  const note =
    kind === "sql" ? (
      <DialogNote>
        Builds the table <CodeName>{pathWords}</CodeName>. You start in the editor with{" "}
        {readsTable ? (
          <>
            a select of <CodeName>{readsTable.name}</CodeName>'s columns
          </>
        ) : (
          <CodeName>select * from</CodeName>
        )}{" "}
        and the tables beside it.
      </DialogNote>
    ) : kind === "code" ? (
      <DialogNote>
        Builds the table <CodeName>{pathWords}</CodeName>. You start in the editor with TypeScript
        that declares its output and yields one row.
      </DialogNote>
    ) : chosenTable ? (
      <DialogNote>
        Builds the table <CodeName>{pathWords}</CodeName>, a copy of {source}'s{" "}
        <CodeName>{chosenTable.name}</CodeName>. Columns and types come from the source table.
      </DialogNote>
    ) : null;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      size="palette"
      footer={
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2">
          <span className="flex min-w-0 flex-1 basis-full flex-col gap-1 sm:basis-auto">
            <PipelinePick
              choice={choice}
              pipelines={pipelines}
              error={pipelineError && newPipeline === null ? pipelineError : undefined}
              onChoose={(next) => {
                setChoice(next);
                setFailed(undefined);
              }}
            />
            {kind === "copy" && chosenTable ? (
              // The keys of the file this choice writes (decision 5).
              <span className="text-meta text-ink-muted" data-writes="">
                Writes <span className="font-mono">{copyKeys(copy)}</span>
              </span>
            ) : null}
          </span>
          <span className="ml-auto flex gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button
              variant="primary"
              type="submit"
              form="new-model"
              loading={busy}
              disabled={!mayKeep}
            >
              Create draft and open
            </Button>
          </span>
        </div>
      }
    >
      <form
        id="new-model"
        className="flex min-w-0 flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        {mayKeep ? null : (
          <Notice tone="plain">
            {editable ? (
              <>
                Making a model takes <PermissionTo permission="resource:write" />.
              </>
            ) : (
              <>Models are written in a dev workspace and promoted to this one.</>
            )}
          </Notice>
        )}
        <KindCards
          kind={kind}
          mayCode={mayCode}
          onKind={(next) => {
            setKind(next);
            setFailed(undefined);
          }}
          onChosen={() => {
            // At once when the field is there, so the next keys typed land in it; a kind that
            // shows it only once chosen gets it after its render.
            if (nameInput.current) nameInput.current.focus();
            else setTimeout(() => nameInput.current?.focus(), 0);
          }}
        />
        {copyPart}
        {newPipeline !== null ? (
          <NewPipelineField
            value={newPipeline}
            error={pipelineError}
            onChange={(next) => setChoice({ newPipeline: next })}
          />
        ) : null}
        <ModelNameField
          pipeline={pipeline}
          value={name}
          inputRef={nameInput}
          error={nameError}
          onChange={(next) => {
            setName(next);
            setNamed(next.trim() !== "");
            if (failed?.on === "name") setFailed(undefined);
          }}
        />
        {copyMode}
        {note}
        {failed?.on === "other" ? (
          <p role="alert" className="m-0 text-body-sm text-danger">
            {failed.text}
          </p>
        ) : null}
        {tried &&
        copyMissing &&
        kind === "copy" &&
        sources.data &&
        offered.some((one) => one.bound) ? (
          <p role="alert" className="m-0 text-body-sm text-danger">
            {copyMissing}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

/**
 * Save as a model, from Queries' Save ▾ (#678, board 04 and 09): the query's SQL becomes a model's,
 * in the pipeline that builds the first table it reads, which can be changed. The query stays as
 * it is.
 */
export function SaveAsModelDialog({
  open,
  root,
  link,
  sql,
  query,
  onClose,
}: {
  open: boolean;
  root: string;
  link: string;
  /** The query's SQL, as it is on screen. */
  sql: string;
  /** The saved query's path, whose name the model starts with. */
  query: string | undefined;
  onClose: () => void;
}) {
  const graph = useLoad<NewModelGraph>(open ? `${root}/models/graph?drafts=true` : null);
  const pipelines = useMemo(() => pipelinesOf(graph.data), [graph.data]);
  const taken = useMemo(
    () => new Set((graph.data?.models ?? []).map((one) => one.path)),
    [graph.data],
  );
  // What the SQL reads, from the check every model's SQL is held to.
  const [inputs, setInputs] = useState<ModelInputRead[]>();
  useEffect(() => {
    if (!open) return;
    let current = true;
    setInputs(undefined);
    api
      .post<{ inputs: ModelInputRead[] }>(`${root}/models/check`, {
        path: "query_as_model",
        body: { sql },
      })
      .then((answer) => current && setInputs(answer.inputs))
      .catch(() => current && setInputs([]));
    return () => {
      current = false;
    };
  }, [open, root, sql]);
  const guessed = inputs && graph.data ? guessPipeline(inputs, graph.data) : undefined;
  const after = modelsRead(inputs ?? []);

  const [picked, setPicked] = useState<string>();
  const [newPipeline, setNewPipeline] = useState("");
  const [name, setName] = useState(() => nameFromQuery(query));
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ on: "name" | "other"; text: string }>();
  useEffect(() => {
    if (!open) return;
    setPicked(undefined);
    setNewPipeline("");
    setName(nameFromQuery(query));
    setTried(false);
    setFailed(undefined);
  }, [open, query]);
  // `+new` for a new pipeline, `~` for none; nothing picked is the guess, or must be picked.
  const value = picked ?? (guessed === undefined ? "" : guessed === "" ? "~" : guessed);
  const choice: PipelineChoice | undefined =
    value === "+new"
      ? { newPipeline }
      : value === "~"
        ? { pipeline: "" }
        : value
          ? { pipeline: value }
          : undefined;
  const pipeline = pipelineOfChoice(choice);
  const pipelineError =
    value === "+new"
      ? pipelineProblem(newPipeline, pipelines, tried)
      : choice === undefined && tried
        ? "Select a pipeline, or Not in a pipeline."
        : undefined;
  const nameError =
    (failed?.on === "name" ? failed.text : undefined) ??
    nameProblem(pipeline ?? "", name, taken, tried);
  const path = modelPath(pipeline ?? "", name);

  const create = async () => {
    setTried(true);
    if (busy || choice === undefined) return;
    if (value === "+new" && pipelineProblem(newPipeline, pipelines, true)) return;
    if (nameProblem(pipeline ?? "", name, taken, true)) return;
    setBusy(true);
    setFailed(undefined);
    try {
      await putDraft(
        root,
        path,
        { ...MODEL, body: { sql } as unknown as Record<string, unknown> },
        { create: true },
      );
      notify.success(`${path} is made as a draft. The query is as it was.`);
      onClose();
      // A query never saved is kept: its SQL is the model's. A saved query stays as it was saved, so
      // leaving asks about its changes.
      navigate(editorOf(link, path), { kept: query === undefined });
    } catch (error) {
      const onName = takenText(error);
      setFailed(onName ? { on: "name", text: onName } : { on: "other", text: failureText(error) });
    } finally {
      setBusy(false);
    }
  };

  const lines = sql.trimEnd().split("\n");
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Save as a model"
      size="palette"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="save-as-model" loading={busy}>
            Create draft and open
          </Button>
        </div>
      }
    >
      <form
        id="save-as-model"
        className="flex min-w-0 flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <figure className="m-0 min-w-0" aria-label="The query's SQL">
          <pre className="m-0 max-h-40 overflow-auto rounded-control border border-line bg-sunken/40 py-2 font-mono text-code">
            {lines.map((line, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the lines of a text, in order
              <span key={at} className="flex">
                <span
                  aria-hidden="true"
                  className="w-9 shrink-0 select-none pr-3 text-right text-ink-subtle"
                >
                  {at + 1}
                </span>
                <span className="whitespace-pre pr-3 text-ink">{line || " "}</span>
              </span>
            ))}
          </pre>
        </figure>
        <SelectField
          name="pipeline"
          label="Pipeline"
          icon={<Workflow aria-hidden="true" size={14} />}
          value={value}
          {...(pipelineError && value !== "+new" ? { error: pipelineError } : {})}
          options={[
            ...(value === "" ? [{ value: "", label: "Select a pipeline" }] : []),
            ...pipelines.map((one) => ({
              value: one,
              label: one === guessed ? `${one} · where the table it reads is built` : one,
            })),
            { value: "~", label: "Not in a pipeline" },
            { value: "+new", label: "New pipeline…" },
          ]}
          onChange={(next) => {
            setPicked(next);
            setFailed(undefined);
          }}
        />
        {value === "+new" ? (
          <NewPipelineField value={newPipeline} error={pipelineError} onChange={setNewPipeline} />
        ) : null}
        <ModelNameField
          pipeline={pipeline}
          value={name}
          error={nameError}
          onChange={(next) => {
            setName(next);
            if (failed?.on === "name") setFailed(undefined);
          }}
        />
        <p className="m-0 text-body-sm text-ink-muted">
          The query stays as it is. The model is a copy of its SQL that builds{" "}
          <CodeName>{name.trim() ? path : pipeline ? `${pipeline}/…` : "…"}</CodeName>
          {after.length > 0 ? (
            <>
              {" "}
              and runs after{" "}
              {after.map((one, at) => (
                <span key={one}>
                  {at > 0 ? (at === after.length - 1 ? " and " : ", ") : null}
                  <CodeName>{one}</CodeName>
                </span>
              ))}
            </>
          ) : null}
          .
        </p>
        {failed?.on === "other" ? (
          <p role="alert" className="m-0 text-body-sm text-danger">
            {failed.text}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}
