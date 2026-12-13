import {
  Button,
  CodeField,
  MultiSelectField,
  NumberField,
  SegmentedControl,
  SelectField,
  Switch,
  TextField,
} from "@volvel/ui";
import {
  Bell,
  Boxes,
  Braces,
  Clock,
  Database,
  KeyRound,
  Lock,
  Pencil,
  Plug,
  Radio,
  Server,
  Table2,
  TriangleAlert,
  Variable,
  Workflow,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { useLoad } from "../api.ts";
import { counted } from "../kit/format.ts";
import { FilterChips } from "../kit/layout.tsx";
import type { ScriptBody } from "./Authoring.tsx";
import { STEP_ICONS } from "./builder/widgetIcons.ts";
import { type CodeChoices, usesOf } from "./CodeSettings.tsx";
import {
  type FoundUse,
  foundInCode,
  inputParts,
  type ReachKind,
  retryWords,
} from "./scriptEditor.ts";

/**
 * The Settings tab of the script editor (#773): six sections, each a sentence until its pencil
 * opens it in place. A connector and a trigger source get the sections that apply to them, and a
 * trigger source one of its own, What it is handed. Every
 * change goes to the draft as it is made, as the other fields of the editor do.
 */

type SectionId = "does" | "handed" | "input" | "reach" | "runs" | "fails" | "flows";

/** The pointers of the body each section sets: a refused one opens its section. */
const POINTERS: Record<SectionId, string[]> = {
  does: ["/body/description"],
  handed: ["/body/mode"],
  input: ["/body/input", "/body/configSchema"],
  reach: ["/body/uses"],
  runs: [
    "/body/timeoutSeconds",
    "/body/retries",
    "/body/memoryMb",
    "/body/concurrency",
    "/body/worker",
  ],
  fails: ["/body/onFailure"],
  flows: ["/body/node"],
};

const TITLES: Record<SectionId, string> = {
  does: "What it does",
  handed: "What it is handed",
  input: "Input",
  reach: "What it can reach",
  runs: "How it runs",
  fails: "If it fails",
  flows: "In flows",
};

export interface ScriptSettingsProps {
  root: string;
  kind: "script" | "connector" | "trigger_source";
  noun: string;
  path: string;
  body: ScriptBody;
  /** The schema as typed, when it is not read from the code. */
  schemaText: string;
  /** The typed schema's field: its label and hint. Nothing for a kind without one. */
  schema?: { label: string; hint: string } | undefined;
  readOnly: boolean;
  change: (next: Partial<ScriptBody>) => void;
  changeFailure: (next: { script?: string | undefined; notify?: string | undefined }) => void;
  changeNode: (node: ScriptBody["node"]) => void;
  changeSchema: (text: string) => void;
  fieldError: (pointer: string) => string | undefined;
  choices: CodeChoices;
  /** What is said while the schema is read from the code, or why it could not be. */
  reading?: ReactNode;
  /** A trigger source's choice of what it is handed. */
  modeField?: ReactNode;
  /** What it says of the mode while closed: "Handed each request to a webhook". */
  modeWords?: string | undefined;
  /** A line under the sections, before "Saved to the draft as you go". */
  note?: ReactNode;
}

export function ScriptSettings(props: ScriptSettingsProps) {
  const { kind, body, readOnly, fieldError } = props;
  const [open, setOpen] = useState<SectionId>();
  const sections: SectionId[] =
    kind === "script"
      ? ["does", "input", "reach", "runs", "fails", "flows"]
      : kind === "connector"
        ? ["does", "input"]
        : ["does", "handed", "reach", "runs"];
  // A setting the server refused opens its section, so the error is in view on its field.
  const refused = sections.find((id) => POINTERS[id].some((pointer) => fieldError(pointer)));
  useEffect(() => {
    if (refused) setOpen(refused);
  }, [refused]);
  const section = (id: SectionId, summary: ReactNode, editor: ReactNode, opener?: ReactNode) => (
    <Section
      key={id}
      title={id === "input" && kind === "connector" ? "A connection's settings" : TITLES[id]}
      open={open === id && !readOnly}
      readOnly={readOnly}
      onOpen={() => setOpen(id)}
      onDone={() => setOpen(undefined)}
      summary={summary}
      opener={opener}
    >
      {editor}
    </Section>
  );
  return (
    <div className="flex flex-col gap-4">
      {sections.map((id) => {
        if (id === "does")
          return section(id, <DoesSummary body={body} />, <DoesEditor {...props} />);
        if (id === "handed")
          return section(
            id,
            <Line icon={<Radio aria-hidden="true" size={14} />}>
              {props.modeWords ?? "Not set yet."}
            </Line>,
            props.modeField,
          );
        if (id === "input")
          return section(
            id,
            <InputSummary {...props} />,
            <InputEditor {...props} />,
            // Read from the code, it has no pencil: it changes in the code.
            kind === "script" && body.schemaSource === "code" ? null : undefined,
          );
        if (id === "reach")
          return <Reach key={id} {...props} open={open === id} setOpen={setOpen} />;
        if (id === "runs")
          return section(id, <RunsSummary {...props} />, <RunsEditor {...props} />);
        if (id === "fails")
          return section(id, <FailsSummary body={body} />, <FailsEditor {...props} />);
        return <Flows key={id} {...props} open={open === id} setOpen={setOpen} />;
      })}
      {props.note}
      {readOnly ? null : (
        <p className="m-0 font-mono text-tag text-ink-subtle">Saved to the draft as you go.</p>
      )}
    </div>
  );
}

/**
 * One section: its heading, then what it is set to as a sentence with a pencil, or, opened, its
 * fields in place with Done. `opener` replaces the pencil; `null` leaves it out.
 */
function Section({
  title,
  open,
  readOnly,
  onOpen,
  onDone,
  summary,
  opener,
  children,
}: {
  title: string;
  open: boolean;
  readOnly: boolean;
  onOpen: () => void;
  onDone: () => void;
  summary: ReactNode;
  opener?: ReactNode;
  children: ReactNode;
}) {
  const heading = useId();
  const box = useRef<HTMLElement>(null);
  const wasOpen = useRef(open);
  // The keyboard goes to Done as it opens, and back to the pencil as it closes.
  useEffect(() => {
    if (open !== wasOpen.current)
      box.current?.querySelector<HTMLElement>(open ? "[data-done]" : "[data-pencil]")?.focus();
    wasOpen.current = open;
  }, [open]);
  return (
    <section ref={box} aria-labelledby={heading} className="flex min-w-0 flex-col gap-1.5">
      <h3
        id={heading}
        className="m-0 font-medium text-ink-muted text-tag uppercase tracking-wide"
        data-section-title=""
      >
        {title}
      </h3>
      {open ? (
        <div className="flex flex-col gap-3 rounded-card border border-action/60 bg-surface p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-body-sm text-ink">{title}</span>
            <Button data-done="" size="small" onClick={onDone}>
              Done
            </Button>
          </div>
          {children}
        </div>
      ) : (
        <div className="flex items-start gap-2 rounded-card border border-line bg-surface p-3">
          <div className="flex min-w-0 flex-1 flex-col gap-2">{summary}</div>
          {readOnly || opener === null
            ? null
            : (opener ?? (
                <Button
                  data-pencil=""
                  size="small"
                  variant="quiet"
                  className="w-7 shrink-0 px-0"
                  aria-label={`Change ${title.toLowerCase()}`}
                  tooltip={`Change ${title.toLowerCase()}`}
                  onClick={onOpen}
                >
                  <Pencil aria-hidden="true" size={14} />
                </Button>
              ))}
        </div>
      )}
    </section>
  );
}

/** A sentence of a closed section, with its icon and a quiet line under it. */
function Line({
  icon,
  children,
  under,
}: {
  icon?: ReactNode;
  children: ReactNode;
  under?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-start gap-2">
      {icon ? <span className="mt-0.5 shrink-0 text-ink-muted">{icon}</span> : null}
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-body-sm text-ink">{children}</span>
        {under ? <span className="text-meta text-ink-muted">{under}</span> : null}
      </div>
    </div>
  );
}

const Name = ({ children }: { children: ReactNode }) => (
  <code className="rounded-inner bg-structure px-1 font-mono">{children}</code>
);

/** A row of a sentence that holds fields: "Give up after [60] seconds." */
function Words({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-body-sm text-ink">
      {children}
    </div>
  );
}

/** A number in a sentence. Its label is said to screen readers only: the sentence says it. */
function SmallNumber(props: Parameters<typeof NumberField>[0] & { width?: string }) {
  const { width = "w-20", ...field } = props;
  return (
    <span className={`${width} shrink-0`}>
      <NumberField {...field} labelHidden />
    </span>
  );
}

// 1. What it does

function DoesSummary({ body }: { body: ScriptBody }) {
  return body.description ? (
    <p className="m-0 text-body-sm text-ink">{body.description}</p>
  ) : (
    <p className="m-0 text-body-sm text-ink-muted">Not described yet.</p>
  );
}

function DoesEditor({ body, change, fieldError }: ScriptSettingsProps) {
  return (
    <TextField
      name="description"
      label="What it does"
      labelHidden
      value={body.description ?? ""}
      required={false}
      error={fieldError("/body/description")}
      onChange={(description) => change({ description })}
    />
  );
}

// 2. Input

/** The schema the input or a connection is checked against, as it stands. */
function schemaOf({ kind, body, schemaText }: ScriptSettingsProps): unknown {
  if (kind === "script" && body.schemaSource === "code") return body.input;
  try {
    return JSON.parse(schemaText);
  } catch {
    return undefined;
  }
}

function InputSummary(props: ScriptSettingsProps) {
  const { kind, body, reading } = props;
  const [shown, setShown] = useState(false);
  const fromCode = kind === "script" && body.schemaSource === "code";
  const parts = inputParts(schemaOf(props));
  const from =
    kind === "connector" ? "A connection has" : fromCode ? "From the code" : "From the schema";
  return (
    <>
      <div className="flex items-start justify-between gap-2">
        <Line
          icon={<Braces aria-hidden="true" size={14} />}
          under={
            kind === "connector"
              ? "The form for a connection of this kind is drawn from it. The secret is not part of it."
              : "Flows and the API are refused input that does not match."
          }
        >
          {parts.length === 0 ? (
            fromCode ? (
              "From the code: any input."
            ) : kind === "connector" ? (
              "A connection has no settings of its own."
            ) : (
              <>
                Any input. Export <Name>input</Name> from the code, or write its JSON Schema.
              </>
            )
          ) : (
            <>
              {from}:{" "}
              {parts.map((part, at) => (
                <span key={part.name}>
                  {at > 0 ? "; " : ""}
                  <Name>{part.name}</Name> {part.is}
                  {part.optional ? ", optional" : ""}
                </span>
              ))}
            </>
          )}
        </Line>
        {fromCode ? (
          <Button
            size="small"
            variant="quiet"
            className="shrink-0"
            aria-expanded={shown}
            onClick={() => setShown(!shown)}
          >
            {shown ? "Hide schema" : "Show schema"}
          </Button>
        ) : null}
      </div>
      {fromCode && shown ? (
        <CodeField
          name="schema"
          label="Input schema, read from your code"
          language="json"
          value={JSON.stringify(body.input ?? {}, null, 2)}
          rows={7}
          readOnly
          hint="From the input export in the code. Change it there, and save."
        />
      ) : null}
      {reading}
    </>
  );
}

function InputEditor({
  kind,
  schema,
  schemaText,
  changeSchema,
  fieldError,
  reading,
}: ScriptSettingsProps) {
  if (!schema) return null;
  return (
    <>
      <CodeField
        name="schema"
        label={schema.label}
        language="json"
        value={schemaText}
        rows={kind === "connector" ? 14 : 7}
        hint={
          kind === "script"
            ? `${schema.hint} Export an input schema made with z from the code, and it is read from there instead.`
            : schema.hint
        }
        error={fieldError(`/body/${kind === "connector" ? "configSchema" : "input"}`)}
        onChange={changeSchema}
      />
      {reading}
    </>
  );
}

// 3. What it can reach

type Filter = "all" | "tables" | "connections" | "secrets" | "variables" | "events";

const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "tables", label: "Tables" },
  { value: "connections", label: "Connections" },
  { value: "secrets", label: "Secrets" },
  { value: "variables", label: "Variables" },
  { value: "events", label: "Events" },
];

/** Under which filter a kind of thing is: groups and data sources are with the connections. */
const FILTER_OF: Record<ReachKind, Filter> = {
  tables: "tables",
  connections: "connections",
  connectionGroups: "connections",
  sources: "connections",
  secrets: "secrets",
  variables: "variables",
  events: "events",
};

const KIND_ICON: Record<ReachKind, ReactNode> = {
  tables: <Table2 aria-hidden="true" size={14} />,
  connections: <Plug aria-hidden="true" size={14} />,
  connectionGroups: <Boxes aria-hidden="true" size={14} />,
  sources: <Database aria-hidden="true" size={14} />,
  secrets: <KeyRound aria-hidden="true" size={14} />,
  variables: <Variable aria-hidden="true" size={14} />,
  events: <Radio aria-hidden="true" size={14} />,
};

const KIND_WORD: Record<ReachKind, string> = {
  tables: "table",
  connections: "connection",
  connectionGroups: "connection group",
  sources: "data source",
  secrets: "secret",
  variables: "variable",
  events: "event",
};

/** The kinds a trigger source may name: the three every code resource has. */
const SOURCE_KINDS: ReachKind[] = ["connections", "secrets", "variables"];
const SCRIPT_KINDS: ReachKind[] = [
  "tables",
  "connections",
  "connectionGroups",
  "sources",
  "secrets",
  "variables",
  "events",
];

interface ReachItem {
  kind: ReachKind;
  name: string;
  /** What is said at its end: "3,592 rows", "HTTP", "Not set in this workspace". */
  detail?: string | undefined;
  /** What the code does with it, when the code uses it. */
  found?: string | undefined;
}

function Reach({
  root,
  kind,
  noun,
  body,
  readOnly,
  change,
  choices,
  fieldError,
  open,
  setOpen,
}: ScriptSettingsProps & { open: boolean; setOpen: (id: SectionId | undefined) => void }) {
  const kinds = kind === "script" ? SCRIPT_KINDS : SOURCE_KINDS;
  const uses = usesOf(body);
  const code = body.source?.code ?? "";
  const found = useMemo(
    () =>
      foundInCode(code)
        .filter((use) => kinds.includes(use.kind))
        .sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind)),
    [code, kinds],
  );
  const tables = useLoad<{ items: { name: string; rowCount?: number }[] }>(`${root}/tables`);
  const connections = useLoad<{ items: { path: string; connector?: string | null }[] }>(
    `${root}/connection-bindings`,
  );
  const selected = (item: { kind: ReachKind; name: string }) =>
    (uses[item.kind] ?? []).includes(item.name);
  const toggle = (item: { kind: ReachKind; name: string }, on: boolean) => {
    const list = uses[item.kind] ?? [];
    change({
      uses: {
        ...uses,
        [item.kind]: on
          ? [...new Set([...list, item.name])]
          : list.filter((one) => one !== item.name),
      },
    });
  };
  const missing = found.filter((use) => !selected(use));
  const selectFound = () => {
    const next = { ...uses };
    for (const use of missing) next[use.kind] = [...new Set([...(next[use.kind] ?? []), use.name])];
    change({ uses: next });
  };

  // Every thing it could reach, with what is known of it.
  const items = useMemo(() => {
    const rows = new Map((tables.data?.items ?? []).map((one) => [one.name, one.rowCount]));
    const types = new Map((connections.data?.items ?? []).map((one) => [one.path, one.connector]));
    const offered: Record<ReachKind, { value: string; hint?: string }[]> = {
      tables: choices.tables,
      connections: choices.connections,
      connectionGroups: choices.groups,
      sources: choices.sources,
      secrets: choices.secrets,
      variables: choices.variables,
      events: choices.events,
    };
    const all: ReachItem[] = [];
    for (const reach of kinds) {
      const known = new Set(offered[reach].map((one) => one.value));
      const detail = (name: string): string | undefined => {
        if (!known.has(name)) return `Not in this workspace`;
        if (reach === "tables") {
          const count = rows.get(name);
          return count === undefined ? undefined : counted(count, "row");
        }
        if (reach === "connections") {
          const type = types.get(name);
          return type ? (type.toUpperCase() === "HTTP" ? "HTTP" : type) : undefined;
        }
        if (reach === "connectionGroups") return "Connection group";
        if (reach === "sources")
          return (
            offered.sources.find((one) => one.value === name)?.hint?.split(".")[0] ?? "Data source"
          );
        return undefined;
      };
      const names = [
        ...new Set([...offered[reach].map((one) => one.value), ...(uses[reach] ?? [])]),
      ];
      for (const name of names) all.push({ kind: reach, name, detail: detail(name) });
    }
    return all;
  }, [choices, kinds, uses, tables.data, connections.data]);

  const chosen = items.filter(
    (item) =>
      selected(item) && !found.some((use) => use.kind === item.kind && use.name === item.name),
  );
  const nothingElse = "no connections, secrets or variables.";
  const heading = useId();
  const error = fieldError("/body/uses");
  const box = useRef<HTMLElement>(null);
  const wasOpen = useRef(open);
  // Back to the pencil as the picker closes. The picker takes the keyboard to its search as it opens.
  useEffect(() => {
    if (!open && wasOpen.current) box.current?.querySelector<HTMLElement>("[data-pencil]")?.focus();
    wasOpen.current = open;
  }, [open]);
  return (
    <section ref={box} aria-labelledby={heading} className="flex min-w-0 flex-col gap-1.5">
      <h3 id={heading} className="m-0 font-medium text-ink-muted text-tag uppercase tracking-wide">
        What it can reach
      </h3>
      {open && !readOnly ? (
        <ReachPicker
          noun={noun}
          items={items}
          found={found}
          selected={selected}
          toggle={toggle}
          onDone={() => setOpen(undefined)}
          error={error}
        />
      ) : (
        <div className="flex items-start gap-2 rounded-card border border-line bg-surface p-3">
          <span className="mt-1 shrink-0 text-ink-muted">
            <Lock aria-hidden="true" size={14} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            {found.length + chosen.length > 0 ? (
              <ul className="m-0 flex list-none flex-wrap items-center gap-x-3 gap-y-1.5 p-0">
                {found.map((use) => (
                  <ReachChip
                    key={`${use.kind}:${use.name}`}
                    kind={use.kind}
                    name={use.name}
                    words={use.access}
                    off={!selected(use)}
                  />
                ))}
                {chosen.map((item) => (
                  <ReachChip key={`${item.kind}:${item.name}`} kind={item.kind} name={item.name} />
                ))}
              </ul>
            ) : null}
            <span className="text-meta text-ink-muted">
              {found.length > 0 ? "Found in the code. " : ""}
              {chosen.length === 0
                ? found.length > 0
                  ? `Nothing else: ${nothingElse}`
                  : kind === "script"
                    ? "Nothing: no tables, connections, secrets or variables."
                    : `Nothing: ${nothingElse}`
                : null}
            </span>
            {missing.length > 0 ? (
              <div className="flex flex-col items-start gap-1.5">
                <span className="flex items-start gap-1.5 text-attention text-meta">
                  <TriangleAlert aria-hidden="true" size={14} className="mt-0.5 shrink-0" />
                  <span>
                    {missing.length} of these {missing.length === 1 ? "is" : "are"} not selected. A
                    run that reaches {missing.length === 1 ? "it" : "them"} fails.
                  </span>
                </span>
                {readOnly ? null : (
                  <Button size="small" onClick={selectFound}>
                    Select what the code uses
                  </Button>
                )}
              </div>
            ) : null}
            {error ? <span className="text-meta text-danger">{error}</span> : null}
          </div>
          {readOnly ? null : (
            <Button
              data-pencil=""
              size="small"
              variant="quiet"
              className="w-7 shrink-0 px-0"
              aria-label="Change what it can reach"
              tooltip="Change what it can reach"
              onClick={() => setOpen("reach")}
            >
              <Pencil aria-hidden="true" size={14} />
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function ReachChip({
  kind,
  name,
  words,
  off = false,
}: {
  kind: ReachKind;
  name: string;
  words?: string | undefined;
  off?: boolean;
}) {
  return (
    <li className="flex items-center gap-1.5 text-body-sm">
      <span
        className={`inline-flex items-center gap-1 rounded-inner border px-1.5 py-0.5 font-mono text-tag ${
          off ? "border-attention/60 border-dashed text-ink-muted" : "border-line text-ink"
        }`}
      >
        {KIND_ICON[kind]}
        <span className="sr-only">{KIND_WORD[kind]} </span>
        {name}
      </span>
      {words ? <span className="text-meta text-ink-muted">{words}</span> : null}
    </li>
  );
}

function ReachPicker({
  noun,
  items,
  found,
  selected,
  toggle,
  onDone,
  error,
}: {
  noun: string;
  items: ReachItem[];
  found: FoundUse[];
  selected: (item: { kind: ReachKind; name: string }) => boolean;
  toggle: (item: { kind: ReachKind; name: string }, on: boolean) => void;
  onDone: () => void;
  error: string | undefined;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => search.current?.focus(), []);
  const fits = (item: { kind: ReachKind; name: string }) =>
    (filter === "all" || FILTER_OF[item.kind] === filter) &&
    item.name.toLowerCase().includes(query.trim().toLowerCase());
  const isFound = (item: ReachItem) =>
    found.some((use) => use.kind === item.kind && use.name === item.name);
  const foundRows: ReachItem[] = found.filter(fits).map((use) => ({
    ...(items.find((item) => item.kind === use.kind && item.name === use.name) ?? use),
    found: use.access,
  }));
  const groups: { title: string; rows: ReachItem[] }[] = [
    { title: "Found in the code", rows: foundRows },
    ...(["tables", "connections", "secrets", "variables", "events"] as const).map((group) => ({
      title: FILTERS.find((one) => one.value === group)?.label ?? group,
      rows: items.filter((item) => FILTER_OF[item.kind] === group && fits(item) && !isFound(item)),
    })),
  ].filter((group) => group.rows.length > 0);
  return (
    <div className="flex flex-col gap-3 rounded-card border border-action/60 bg-surface p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-body-sm text-ink">What it can reach</span>
        <Button size="small" onClick={onDone}>
          Done
        </Button>
      </div>
      <input
        ref={search}
        type="search"
        aria-label="Find a table, connection, secret or variable"
        placeholder="Find a table, connection, secret…"
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
        className="h-control w-full rounded-control border border-line-control bg-field px-3 text-body-sm text-ink placeholder:text-ink-muted/70"
      />
      <FilterChips label="Show" options={FILTERS} value={filter} onChange={setFilter} />
      {groups.length === 0 ? (
        <p className="m-0 text-body-sm text-ink-muted">
          {query
            ? `Nothing here is named like "${query}".`
            : "Nothing of this kind is in the workspace."}
        </p>
      ) : (
        groups.map((group) => (
          <fieldset key={group.title} className="m-0 flex min-w-0 flex-col border-0 p-0">
            <legend className="mb-1 font-medium text-ink-muted text-tag uppercase tracking-wide">
              {group.title}
            </legend>
            {group.rows.map((item) => (
              <label
                key={`${item.kind}:${item.name}`}
                className="flex min-w-0 cursor-pointer items-center gap-2 rounded-inner px-1 py-1 hover:bg-structure"
              >
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-[var(--vx-color-action)]"
                  checked={selected(item)}
                  onChange={(event) => toggle(item, event.currentTarget.checked)}
                />
                <span className="shrink-0 text-ink-muted">{KIND_ICON[item.kind]}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-body-sm text-ink">
                  {item.name}
                  <span className="sr-only">, {KIND_WORD[item.kind]}</span>
                </span>
                {item.found || item.detail ? (
                  <span className="shrink-0 text-meta text-ink-muted">
                    {item.found ?? item.detail}
                  </span>
                ) : null}
              </label>
            ))}
          </fieldset>
        ))
      )}
      {error ? <span className="text-meta text-danger">{error}</span> : null}
      <p className="m-0 text-meta text-ink-muted">
        A {noun} reaches only what is selected. Groups of connections and data sources are under
        Connections.
      </p>
    </div>
  );
}

// 4. How it runs

const DEFAULT_TIMEOUT = { script: 60, trigger_source: 30, connector: 30 } as const;

function laneOf(body: ScriptBody): { limit: number | undefined; key: string } {
  const { concurrency } = body;
  if (typeof concurrency === "object") return { limit: concurrency.limit, key: concurrency.key };
  return { limit: concurrency, key: "" };
}

function RunsSummary({ kind, body }: ScriptSettingsProps) {
  const timeout = body.timeoutSeconds ?? DEFAULT_TIMEOUT[kind];
  const retries = body.retries;
  const lane = laneOf(body);
  const tries =
    retries && retries.limit > 0
      ? `, then tried again ${counted(retries.limit, "time")}, ${retries.delaySeconds} s apart${retries.backoff ? " and longer each time" : ""}`
      : ", and is not tried again";
  const pool = body.worker ? `The ${body.worker} pool` : "Default pool";
  const atOnce =
    lane.limit === undefined
      ? "any number at once"
      : `${lane.limit} at a time${lane.key ? `, one per ${lane.key.replace(/^input\./, "")}` : ""}`;
  return (
    <>
      <Line icon={<Clock aria-hidden="true" size={14} />}>
        Gives up after {timeout} s{tries}
      </Line>
      <Line icon={<Server aria-hidden="true" size={14} />}>
        {kind === "script" ? `${pool} · up to ${body.memoryMb ?? 512} MB · ${atOnce}` : pool}
      </Line>
    </>
  );
}

function RunsEditor({ kind, body, change, fieldError, choices, schemaText }: ScriptSettingsProps) {
  const timeoutDefault = DEFAULT_TIMEOUT[kind];
  const retries = body.retries;
  const lane = laneOf(body);
  const pools = [
    ...new Set([
      ...(choices.pools.data?.items ?? []).flatMap((pool) => (pool.name ? [pool.name] : [])),
      ...(body.worker ? [body.worker] : []),
    ]),
  ];
  // The lane is picked from the input's own fields.
  const input =
    body.schemaSource === "code"
      ? body.input
      : (() => {
          try {
            return JSON.parse(schemaText);
          } catch {
            return undefined;
          }
        })();
  const fields = inputParts(input).map((part) => part.name);
  const keys = [
    ...new Set([...fields.map((name) => `input.${name}`), ...(lane.key ? [lane.key] : [])]),
  ];
  const triesWords = retries
    ? retryWords(retries.limit, retries.delaySeconds, retries.backoff)
    : undefined;
  return (
    <>
      <Words>
        Give up after
        <SmallNumber
          name="timeout"
          label="Give up after (seconds)"
          value={body.timeoutSeconds}
          min={1}
          max={kind === "script" ? 3600 : 300}
          error={fieldError("/body/timeoutSeconds")}
          onChange={(value) => change({ timeoutSeconds: value ?? timeoutDefault })}
        />
        seconds.
      </Words>
      {retries ? (
        <div className="flex flex-col gap-1.5">
          <Words>
            If it fails, try again
            <SmallNumber
              name="retries"
              label="Try again (times)"
              width="w-16"
              value={retries.limit}
              min={0}
              max={10}
              error={fieldError("/body/retries/limit")}
              onChange={(value) => change({ retries: { ...retries, limit: value ?? 0 } })}
            />
            {retries.limit === 1 ? "time" : "times"}
            {retries.limit > 0 ? "," : "."}
          </Words>
          {retries.limit > 0 ? (
            <div className="flex flex-col gap-1 border-line border-l-2 pl-3">
              <Words>
                waiting
                <SmallNumber
                  name="retry-delay"
                  label="Wait between tries (seconds)"
                  width="w-16"
                  value={retries.delaySeconds}
                  min={0}
                  max={3600}
                  error={fieldError("/body/retries/delaySeconds")}
                  onChange={(value) =>
                    change({ retries: { ...retries, delaySeconds: value ?? 30 } })
                  }
                />
                s,
                <SegmentedControl
                  label="Wait between tries"
                  size="small"
                  options={[
                    { value: "same", label: "the same" },
                    { value: "longer", label: "longer each time" },
                  ]}
                  value={retries.backoff ? "longer" : "same"}
                  onChange={(value) =>
                    change({ retries: { ...retries, backoff: value === "longer" } })
                  }
                />
              </Words>
              {triesWords ? <span className="text-meta text-ink-muted">{triesWords}</span> : null}
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-col gap-1.5 border-line border-t pt-3">
        <SelectField
          name="worker"
          label="Runs on"
          value={body.worker ?? ""}
          options={[
            { value: "", label: "The default pool" },
            ...pools.map((name) => ({ value: name, label: `The ${name} pool` })),
          ]}
          error={fieldError("/body/worker")}
          onChange={(worker) => change({ worker: worker === "" ? undefined : worker })}
        />
      </div>
      {kind === "script" ? (
        <>
          <Words>
            Up to
            <SmallNumber
              name="memory"
              label="Memory (MB)"
              value={body.memoryMb}
              min={64}
              max={4096}
              step={1}
              placeholder="512"
              error={fieldError("/body/memoryMb")}
              onChange={(value) => change({ memoryMb: value })}
            />
            MB each run.
          </Words>
          <div className="flex flex-col gap-1">
            <Words>
              Run
              <SmallNumber
                name="concurrency"
                label="Runs at once"
                width="w-16"
                value={lane.limit}
                min={1}
                max={64}
                step={1}
                placeholder="any"
                error={fieldError("/body/concurrency")}
                onChange={(limit) =>
                  change({
                    concurrency:
                      limit === undefined ? undefined : lane.key ? { key: lane.key, limit } : limit,
                  })
                }
              />
              at a time
              {lane.limit === undefined ? "." : ","}
              {lane.limit === undefined ? null : (
                <span className="min-w-44">
                  <SelectField
                    name="concurrencyKey"
                    label="One lane for each value of"
                    labelHidden
                    value={lane.key}
                    options={[
                      { value: "", label: "across all its runs" },
                      ...keys.map((key) => ({
                        value: key,
                        label: `one per ${key.replace(/^input\./, "")}`,
                      })),
                    ]}
                    onChange={(key) =>
                      change({
                        concurrency:
                          lane.limit === undefined
                            ? undefined
                            : key
                              ? { key, limit: lane.limit }
                              : lane.limit,
                      })
                    }
                  />
                </span>
              )}
            </Words>
            {lane.limit === undefined ? (
              <span className="text-meta text-ink-muted">Empty: no limit of its own.</span>
            ) : lane.key ? (
              <span className="text-meta text-ink-muted">
                Runs for the same <Name>{lane.key}</Name> take turns. Runs for other values go
                ahead.
              </span>
            ) : fields.length === 0 ? (
              <span className="text-meta text-ink-muted">
                The input has no fields, so its runs cannot take turns by one of them.
              </span>
            ) : null}
          </div>
        </>
      ) : null}
    </>
  );
}

// 5. If it fails

function FailsSummary({ body }: { body: ScriptBody }) {
  const { script, notify } = body.onFailure ?? {};
  if (!script && !notify)
    return (
      <Line
        icon={<Bell aria-hidden="true" size={14} />}
        under="Nothing of its own starts, and no summary is sent."
      >
        Workspace alert <span className="text-ink-muted">(the default)</span>
      </Line>
    );
  return (
    <Line icon={<Bell aria-hidden="true" size={14} />}>
      If it fails for the last time
      {script ? (
        <>
          , it starts <Name>{script}</Name> with the failed run as its input, in place of the
          workspace alert
        </>
      ) : null}
      {script && notify ? ", and" : ","}
      {notify ? (
        <>
          {" "}
          posts a summary to <Name>{notify}</Name>
        </>
      ) : null}
      .
    </Line>
  );
}

function FailsEditor({ path, body, changeFailure, choices, fieldError }: ScriptSettingsProps) {
  const { script, notify } = body.onFailure ?? {};
  return (
    <>
      <SelectField
        name="onFailureScript"
        label="Start"
        value={script ?? ""}
        options={[
          { value: "", label: "Nothing: the workspace alert" },
          ...choices.scripts
            .filter((one) => one.value !== path)
            .map((one) => ({ value: one.value, label: one.label })),
        ]}
        {...(script
          ? { hint: "With the failed run as its input, in place of the workspace alert." }
          : {})}
        error={fieldError("/body/onFailure/script")}
        onChange={(next) => changeFailure({ script: next || undefined })}
      />
      <SelectField
        name="onFailureNotify"
        label="and post a summary to"
        value={notify ?? ""}
        options={[
          { value: "", label: "No connection" },
          ...choices.connections.map((one) => ({ value: one.value, label: one.label })),
        ]}
        hint="An HTTP connection."
        error={fieldError("/body/onFailure/notify")}
        onChange={(next) => changeFailure({ notify: next || undefined })}
      />
    </>
  );
}

// 6. In flows

/** "uptime/seed-examples" → "Seed examples": a step name to start from. */
export function stepNameOf(path: string): string {
  const last = path.split("/").pop() ?? path;
  const words = last.replace(/[-_]+/g, " ").trim();
  return words ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : "";
}

function Flows({
  path,
  body,
  readOnly,
  changeNode,
  fieldError,
  open,
  setOpen,
}: ScriptSettingsProps & { open: boolean; setOpen: (id: SectionId | undefined) => void }) {
  const node = body.node;
  // A step's other settings come back when it is offered again, as they were.
  const cleared = useRef<ScriptBody["node"]>(undefined);
  const offer = () => {
    changeNode({
      ...(cleared.current ?? {}),
      label: cleared.current?.label || stepNameOf(path) || "Step",
    });
    setOpen("flows");
  };
  const summary = node ? (
    <Line
      icon={<Workflow aria-hidden="true" size={14} />}
      under={node.category ? `Listed under ${node.category}.` : undefined}
    >
      Offered as a step in the flow editor, named{" "}
      <strong className="font-medium">{node.label}</strong>.
    </Line>
  ) : (
    <div className="flex items-start justify-between gap-2">
      <Line
        icon={<Workflow aria-hidden="true" size={14} />}
        under="Flows can still call it by path."
      >
        Not offered as a step
      </Line>
      {readOnly ? null : (
        <Button size="small" className="shrink-0" onClick={offer}>
          Offer
        </Button>
      )}
    </div>
  );
  return (
    <Section
      title="In flows"
      open={open && !readOnly}
      readOnly={readOnly}
      onOpen={() => setOpen("flows")}
      onDone={() => setOpen(undefined)}
      summary={summary}
      opener={node ? undefined : null}
    >
      <Switch
        name="stepOffered"
        label="Offer it as a step in the flow editor"
        checked={Boolean(node)}
        onChange={(on) => {
          if (on) return offer();
          cleared.current = node ?? cleared.current;
          changeNode(undefined);
        }}
      />
      {node ? (
        <>
          <TextField
            name="stepLabel"
            label="Step name"
            value={node.label}
            required
            maxLength={60}
            error={fieldError("/body/node/label")}
            onChange={(label) => changeNode({ ...node, label })}
          />
          <div className="grid grid-cols-2 gap-3">
            <SelectField
              name="stepIcon"
              label="Icon"
              value={node.icon ?? ""}
              options={[{ value: "", label: "None" }, ...STEP_ICONS]}
              onChange={(icon) => {
                const { icon: _gone, ...rest } = node;
                changeNode(icon === "" ? rest : { ...rest, icon });
              }}
            />
            <TextField
              name="stepCategory"
              label="Group"
              value={node.category ?? ""}
              placeholder="This workspace's"
              required={false}
              maxLength={40}
              hint="The heading it is listed under."
              onChange={(category) => {
                const { category: _gone, ...rest } = node;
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
            value={node.takes ?? []}
            placeholder="None"
            hint="What a flow may give the script that it does not name itself."
            onChange={(takes) => {
              const { takes: _gone, ...rest } = node;
              changeNode(takes.length === 0 ? rest : { ...rest, takes });
            }}
          />
        </>
      ) : null}
    </Section>
  );
}
