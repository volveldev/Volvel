import { parameterMisfit, QUERY_PARAMETER_TYPES } from "@volvel/manifest";
import {
  Button,
  CheckboxField,
  iconClassesOf,
  Kbd,
  Menu,
  Notice,
  SelectField,
  TextField,
} from "@volvel/ui";
import { ChevronDown, Ellipsis, Play, Save, Workflow } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { type ApiError, api, useLoad, useLoadOf } from "../api.ts";
import { ask, failureText, notify, takenText } from "../ask.tsx";
// The editor is large and is loaded when a query is first written.
import type { CodeEditorHandle, Marker } from "../editor/CodeEditor.tsx";
import { plainEditorOnly } from "../editor/plain.ts";
import { PermissionTo } from "../kit/Can.tsx";
import { DraftClash } from "../kit/DraftClash.tsx";
import { type DraftRead, putDraft, readDraft } from "../kit/draftApi.ts";
import { useDraftSave } from "../kit/draftSave.ts";
import { counted } from "../kit/format.ts";
import { keysOf } from "../kit/keys.ts";
import { Loading } from "../kit/LoadState.tsx";
import { PageHeader, SectionLabel } from "../kit/layout.tsx";
import { DraftPresence } from "../kit/presence.tsx";
import { ApplyingNotice, useProposalApplier } from "../kit/proposals.tsx";
import { TakeOverBar } from "../kit/ReadOnlyBar.tsx";
import { useRemoveDraft } from "../kit/RemoveDraftButton.tsx";
import { ReferenceList } from "../kit/references.tsx";
import {
  insertAtCursor,
  LimitChip,
  type RowsState,
  RowsTabs,
  RowsView,
  rowsNote,
  runHint,
  SqlAndRows,
  TableBrowser,
  useWorkbenchMemory,
  WorkbenchFrame,
  type WorkbenchSchema,
} from "../kit/SqlWorkbench.tsx";
import { parametersIn } from "../kit/sqlParameters.ts";
import { DraftMark } from "../kit/status.tsx";
import { useTitleObject } from "../kit/title.ts";
import { SaveAsModelDialog } from "../pipelines/NewModel.tsx";
import { navigate, useNavigationGuard, useUrlParam } from "../router.tsx";
import { ResourceIdentity } from "./ResourceIdentity.tsx";

const CodeEditor = lazy(() =>
  import("../editor/CodeEditor.tsx").then((module) => ({ default: module.CodeEditor })),
);

interface Result {
  columns: { name: string; type: string }[];
  rows: unknown[][];
  truncated: boolean;
  tables: string[];
  sql: string;
}

interface Parameter {
  name: string;
  type: string;
  label?: string;
  default?: unknown;
  required?: boolean;
}

interface SavedQuery {
  path: string;
  title?: string;
  /** The deployed path, when a draft renames the query. */
  renamedFrom?: string;
  description: string;
  sql: string;
  parameters: Parameter[];
  ownership: string;
  draft: "new" | "changed" | "removed" | null;
}

/** Where in the text a refusal points, read from the path the API gives it. */
function placeOf(error: ApiError): { line: number; column: number } | undefined {
  const at = /\/(\d+):(\d+)$/.exec(error.fields?.[0]?.path ?? "");
  return at ? { line: Number(at[1]), column: Number(at[2]) } : undefined;
}

/**
 * What was typed for a parameter, as the value the query is given: a value, or what is wrong with
 * the text in the words the server would use. Nothing is guessed: a word that is not a number is
 * not sent as nothing.
 */
export function readTyped(
  type: string,
  text: string,
): { value: unknown; problem?: undefined } | { problem: string } {
  const trimmed = text.trim();
  if (trimmed === "") return { value: null };
  let value: unknown = type === "text" ? text : trimmed;
  if (type === "integer" || type === "number") {
    value = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(trimmed) ? Number(trimmed) : trimmed;
  } else if (type === "boolean") {
    value = /^(true|yes)$/i.test(trimmed) ? true : /^(false|no)$/i.test(trimmed) ? false : trimmed;
  }
  const problem = parameterMisfit(type, value);
  return problem ? { problem: `Must be ${problem}.` } : { value };
}

/** The parameters a query's text uses: what is known of them, or a text one for each `$n`. */
function parametersFor(text: string, known: Parameter[]): Parameter[] {
  return Array.from(
    { length: parametersIn(text) },
    (_, at) => known[at] ?? { name: `$${at + 1}`, type: "text" },
  );
}

/** What is typed for a query, as saved together: the text, what it is for, and its parameters. */
interface QueryDraft {
  sql: string;
  description: string;
  declared: Parameter[];
}

/** The most rows one run may ask for, when the server does not say: it holds to its own. */
const MOST_ROWS = 10_000;
const NAME = /^[a-z][a-z0-9_]*$/;
const NAME_WORDS = "Lowercase letters, digits and underscores, starting with a letter.";

/** What a parameter's default is, as typed. */
const defaultText = (value: unknown) =>
  value === undefined || value === null ? "" : String(value);

/** What is wrong with what each parameter says of itself: its name, and a default that does not fit. */
function declaredProblems(all: Parameter[]) {
  return all.map((one, at) => ({
    name: one.name.startsWith("$")
      ? undefined
      : !NAME.test(one.name)
        ? NAME_WORDS
        : all.some((other, place) => place !== at && other.name === one.name)
          ? "Another parameter has this name."
          : undefined,
    default:
      typeof one.default === "string" && one.default.trim() !== ""
        ? readTyped(one.type, one.default).problem
        : undefined,
  }));
}

/** The body a save sends for a query as it is on screen. */
function queryBody(now: QueryDraft): Record<string, unknown> {
  const all = parametersFor(now.sql, now.declared);
  return {
    ...(now.description.trim() ? { description: now.description.trim() } : {}),
    sql: now.sql,
    ...(all.length > 0 ? { parameters: all.map(written) } : {}),
  };
}

/** A parameter as the manifest keeps it: a default as its type, an empty label and a false `required` left out. */
function written(one: Parameter, place: number): Parameter {
  const given = typeof one.default === "string" ? readTyped(one.type, one.default) : undefined;
  const value = given && "value" in given ? given.value : one.default;
  return {
    name: one.name.startsWith("$") ? `p${place + 1}` : one.name,
    type: one.type,
    ...(one.label?.trim() ? { label: one.label.trim() } : {}),
    ...(value !== undefined && value !== null && value !== "" ? { default: value } : {}),
    ...(one.required ? { required: true } : {}),
  };
}

/** A value for a parameter, typed as its type asks: a menu for yes or no, a date field for a date. */
function TypedField({
  name,
  label,
  type,
  value,
  onChange,
  error,
  hint,
}: {
  name: string;
  label: string;
  type: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  hint?: string | undefined;
}) {
  return type === "boolean" ? (
    <SelectField
      name={name}
      label={label}
      options={[
        { value: "", label: "Not set" },
        { value: "true", label: "Yes" },
        { value: "false", label: "No" },
      ]}
      value={value}
      onChange={onChange}
    />
  ) : (
    <TextField
      name={name}
      label={label}
      required={false}
      {...(type === "date" ? { type: "date" as const } : {})}
      {...(hint ? { hint } : {})}
      {...(error ? { error } : {})}
      value={value}
      onChange={onChange}
    />
  );
}

/**
 * Questions asked of the workspace's tables in SQL, in the SQL workbench (#674): the tables on
 * the left, the SQL in the middle, the rows below. A query only reads; it names tables by their
 * paths; each table's row policy applies to whoever runs it. A query worth keeping is saved by
 * name, and is then a resource like any other: drafted, deployed and promoted.
 */
export function Queries({
  root,
  link,
  editable = true,
}: {
  root: string;
  link: string;
  /** Only a dev workspace keeps queries. Others are given what is promoted to them. */
  editable?: boolean;
}) {
  const schema = useLoad<WorkbenchSchema>(`${root}/queries/schema`);
  const saved = useLoad<{ items: SavedQuery[] }>(`${root}/queries`);
  const memory = useWorkbenchMemory(root, "queries");
  const [open, setOpen] = useUrlParam("query", undefined, { push: true });
  const [text, setText] = useState("");
  const [typed, setTyped] = useState<Record<string, string>>({});
  // What the query says of itself, saved with its text.
  const [description, setDescription] = useState("");
  const [declared, setDeclared] = useState<Parameter[]>([]);
  /** How many rows a run asks for: the chip's choice. */
  const [limit, setLimit] = useState(1000);
  // Save as a model (#678), open over the query.
  const [asModel, setAsModel] = useState(false);
  const [result, setResult] = useState<Result>();
  const [refusal, setRefusal] = useState<{
    message: string;
    line?: number;
    column?: number;
    code?: string;
  }>();
  const [started, setStarted] = useState<string>();
  const busy = started !== undefined;
  /** Counts the runs, and the queries opened: an answer to an earlier one is not shown. */
  const turn = useRef(0);
  /** Another query is on the screen: what ran for the one before is not its answer. */
  const forgetRun = () => {
    turn.current += 1;
    setStarted(undefined);
    setResult(undefined);
    setRefusal(undefined);
    setTook(undefined);
  };
  /** Run was pressed with a value that does not fit: the fields then say so, as they are typed. */
  const [attempted, setAttempted] = useState(false);
  const [took, setTook] = useState<number>();
  const [reveal, setReveal] = useState<{ line: number; column?: number; at: number }>();

  /** The query that opens once the list has been read again, after the draft that renamed it went. */
  const [coming, setComing] = useState<string>();
  const listed = saved.data?.items.find((one) => one.path === open);
  useTitleObject(listed ? (listed.title ?? listed.path) : undefined);
  // Saving is offered to whoever may do it, in a workspace where queries are kept.
  const mayKeep = editable && schema.data?.maySave !== false;
  // The list gives what is deployed. A query with a draft is opened as its draft: its text, its
  // parameters, and the revision a save is based on.
  const drafted = useLoadOf<DraftRead<Partial<SavedQuery>>>(
    listed?.draft ? `${root}/drafts/${listed.path}` : null,
  );
  const ready = !listed?.draft || drafted.data?.path === listed.path || drafted.error !== undefined;
  const removing = listed?.draft === "removed";
  // One defined in code is read only until it is taken over (#679, the thin bar): its text can
  // still be run as it is typed, and Save waits for Take over.
  const [tookOver, setTookOver] = useState<string>();
  const current: SavedQuery | undefined =
    listed && drafted.data?.body && !drafted.data.deleted && ready
      ? {
          ...listed,
          description: drafted.data.body.description ?? "",
          sql: drafted.data.body.sql ?? "",
          parameters: drafted.data.body.parameters ?? [],
        }
      : listed;
  const heldByCode =
    mayKeep && current?.ownership === "code" && !current.draft && tookOver !== current.path;
  // What a save sends is the text as it is when it goes out. A query saved for the first time
  // keeps its text on screen when its address changes to its name: it is not read back.
  const target = useRef<string>(undefined);
  const savedAs = useRef<string>(undefined);
  const creating = useRef(false);
  const createRefusal = useRef<unknown>(undefined);
  const keep = useDraftSave<QueryDraft, { revision: number }>({
    send: async (now, at) => {
      const all = parametersFor(now.sql, now.declared);
      // What is wrong with a parameter is said on its field: nothing is sent while it is.
      if (declaredProblems(all).some((one) => one.name || one.default)) {
        throw new Error("A parameter's name or default is not right. It is said on its field.");
      }
      return putDraft<{ revision: number }>(
        root,
        target.current as string,
        {
          kind: "query",
          schemaVersion: 1,
          body: queryBody(now),
        },
        // A query not yet named is a create: it never replaces what is at the path. One with no
        // draft yet makes its first.
        at ? { revision: at } : current ? { first: true } : { create: true },
      );
    },
    applied: (_answer, _sent, newest) => {
      const path = target.current as string;
      if (newest) {
        notify.success(`${path} is saved as a draft. It can be run by name once it is deployed.`, {
          link: { label: "Review and deploy", href: `${link}/release` },
        });
      }
      saved.reload();
      if (open !== path) {
        savedAs.current = path;
        setOpen(path);
      }
    },
    failed: (error) => {
      // While a new query is named, the refusal is said in the naming dialog instead.
      if (creating.current) createRefusal.current = error;
      else notify.error(error);
    },
  });
  /** Something about the query changed: on top of the newest, so that two changes both stay. */
  const edit = (part: Partial<QueryDraft>) => {
    const next = { sql: text, description, declared, ...keep.value(), ...part };
    if (part.sql !== undefined) setText(part.sql);
    if (part.description !== undefined) setDescription(part.description);
    if (part.declared) setDeclared(part.declared);
    keep.edit(next);
  };
  const changeText = (next: string) => edit({ sql: next });
  /** One parameter says something of itself: all of them are written out first, as they will be saved. */
  const change = (at: number, part: Partial<Parameter>) =>
    edit({
      declared: parametersFor(keep.value()?.sql ?? text, keep.value()?.declared ?? declared).map(
        (one, place) => (place === at ? { ...one, ...part } : one),
      ),
    });
  // Typed and not kept: a saved query's changes not yet saved, or a new query's text.
  const unkept = keep.dirty && (current !== undefined || text.trim() !== "");
  const unkeptWords = current
    ? `Your changes to ${current.path} are not saved.`
    : "This query is not saved.";
  // Leaving the screen asks as well: nothing here saves itself. `go` asks for a change of query.
  useNavigationGuard(unkept, unkeptWords);
  /** Opens a saved query, or an empty one, asking first when what is typed would be lost. */
  const go = async (path: string | undefined) => {
    if (path === open) return;
    if (unkept) {
      const leave = await ask.confirm({
        title: "Leave without saving?",
        text: unkeptWords,
        action: "Leave",
        cancel: "Stay",
        danger: true,
        elsewhere: true,
      });
      if (!leave) return;
    }
    if (path === undefined) clearEditor();
    setOpen(path);
  };
  /** A query put on the screen as it is saved: nothing is unsaved. */
  const show = (one: QueryDraft, revision?: number) => {
    setText(one.sql);
    setDescription(one.description);
    setDeclared(one.declared);
    keep.reset(one, revision);
    setTyped({});
  };
  const clearEditor = () => {
    // Nothing saved is on the screen any more: the query that was can be opened again.
    shown.current = undefined;
    show({ sql: "", description: "", declared: [] });
    forgetRun();
  };
  // Opening a saved query puts its text in the editor, once its draft is read when it has one.
  // What is typed after is the editor's: a save, or a reload of the list, does not replace it.
  const shown = useRef<string>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a change of query replaces the text
  useEffect(() => {
    if (!current) return;
    const key = `${current.path}:${removing}`;
    // What was just saved from this screen is already here, with whatever was typed since.
    if (savedAs.current === current.path) {
      savedAs.current = undefined;
      shown.current = key;
      return;
    }
    if (shown.current === key || !ready) return;
    shown.current = key;
    show(
      { sql: current.sql, description: current.description, declared: current.parameters },
      drafted.data?.revision,
    );
    forgetRun();
  }, [current?.path, ready, removing]);
  /** What is saved at the open query now, put on the screen in place of what is there. */
  const takeTheirs = async () => {
    if (!listed) return;
    const [list, theirs] = await Promise.all([
      api.get<{ items: SavedQuery[] }>(`${root}/queries`),
      // Nothing only when there is no draft: a read that failed is said, and the text stays.
      readDraft<Partial<SavedQuery>>(root, listed.path),
    ]);
    const now = list.items.find((one) => one.path === listed.path);
    const body = theirs && !theirs.deleted ? theirs.body : now;
    shown.current = `${listed.path}:${now?.draft === "removed"}`;
    show(
      {
        sql: body?.sql ?? "",
        description: body?.description ?? "",
        declared: body?.parameters ?? [],
      },
      theirs?.revision,
    );
    await saved.reload();
    await drafted.reload();
  };

  // The assistant's proposals for this query's draft land here while it is open (decision 0010, 3).
  // The query is saved by Save, as its typing is: Apply leaves it unsaved, and Leave asks first.
  const sqlEditor = useRef<CodeEditorHandle | null>(null);
  const { applying } = useProposalApplier({
    kind: "query",
    path: current?.path,
    read: () => queryBody({ sql: text, description, declared, ...keep.value() }),
    write: (body) => {
      const sql = typeof body.sql === "string" ? body.sql : "";
      // The text goes through the editor's history, one step its Undo takes back; the
      // description and the parameters beside it are set with it, and have no history.
      if (sqlEditor.current && sql !== (keep.value()?.sql ?? text)) sqlEditor.current.apply(sql);
      edit({
        sql,
        description: typeof body.description === "string" ? body.description : "",
        declared: Array.isArray(body.parameters) ? (body.parameters as Parameter[]) : [],
      });
    },
    readOnly: removing || !mayKeep || schema.data?.maySql === false,
  });

  // The editor completes from what the workspace has.
  useEffect(() => {
    if (!schema.data || plainEditorOnly()) return;
    const known = schema.data;
    void import("../editor/monaco.ts").then(({ setSqlSchema }) =>
      setSqlSchema({ ...known, tables: known.tables.filter((table) => table.inSql !== false) }),
    );
  }, [schema.data]);

  const parameters = useMemo<Parameter[]>(() => parametersFor(text, declared), [text, declared]);
  const about = declaredProblems(parameters);

  /** What each parameter is given, or what is wrong with what was typed for it. */
  const readings = parameters.map((one, at) => {
    const given = typed[String(at)] ?? defaultText(one.default);
    // A parameter that is needed has no default to fall back on: it is asked for here.
    if (one.required && given.trim() === "") return { problem: "A value is needed." };
    return readTyped(one.type, given);
  });
  const problems = Object.fromEntries(
    parameters.flatMap((_one, at) => {
      const reading = readings[at];
      return reading?.problem ? [[String(at), reading.problem]] : [];
    }),
  );
  // Asked of the server by name, which asks no SQL of whoever runs: what is saved and deployed.
  const byName = current && !current.draft && !keep.dirty ? current : undefined;
  // While the schema is not read, a run is let through: the server says whether it may.
  const maySql = schema.data?.maySql !== false;
  const mayRun = maySql || byName !== undefined;
  const most = schema.data?.mostRows ?? MOST_ROWS;

  const run = async () => {
    if (text.trim() === "" || busy || !mayRun) return;
    // A value that does not fit is said on its field, and nothing is asked of the server.
    if (Object.keys(problems).length > 0) {
      setRefusal(undefined);
      setResult(undefined);
      setAttempted(true);
      return;
    }
    turn.current += 1;
    const mine = turn.current;
    setStarted(new Date().toISOString());
    setRefusal(undefined);
    // What a run gives is shown where it lands, whichever tab was open.
    if (memory.tab !== undefined && memory.tab !== "rows") memory.setTab("rows");
    const begun = performance.now();
    try {
      const values = readings.map((reading) => ("value" in reading ? reading.value : null));
      // Without `sql:read` a saved query is run by name, as the route allows: its own text, by
      // whoever may read the tables it names. A parameter left empty takes its default there.
      const answer =
        maySql || !byName
          ? await api.post<Result>(`${root}/queries/run`, {
              sql: text,
              ...(parameters.length > 0 ? { params: values } : {}),
              limit,
            })
          : await api.get<Result>(
              `${root}/queries/saved/${byName.path}?${new URLSearchParams({
                limit: String(limit),
                ...(parameters.length > 0
                  ? {
                      params: JSON.stringify(
                        Object.fromEntries(
                          parameters.flatMap((one, at) =>
                            values[at] === null ? [] : [[one.name, values[at]]],
                          ),
                        ),
                      ),
                    }
                  : {}),
              })}`,
            );
      if (mine !== turn.current) return;
      setResult(answer);
      setTook(Math.round(performance.now() - begun));
    } catch (error) {
      if (mine !== turn.current) return;
      const caught = error as ApiError;
      const place = placeOf(caught);
      setResult(undefined);
      setRefusal({
        message: caught.fields?.[0]?.message ?? caught.message,
        ...(caught.code ? { code: caught.code } : {}),
        ...(place ?? {}),
      });
      if (place) setReveal({ ...place, at: Date.now() });
    } finally {
      if (mine === turn.current) setStarted(undefined);
    }
  };

  const save = async () => {
    // Not for someone who may not keep one, and not for nothing: Mod+S on an empty query asks no name.
    if (removing || !ready || !mayKeep || text.trim() === "") return;
    if (heldByCode) return;
    if (current) {
      target.current = current.path;
      await keep.save(true);
      return;
    }
    // A new query is a create: a name that is taken is said on the field, keeping what was typed.
    await ask.prompt({
      title: "Save this query",
      text: "It is kept by name as a resource of the workspace: a draft until it is deployed.",
      label: "Name, such as reports/fees",
      action: "Save",
      submit: async (value) => {
        target.current = value.trim();
        createRefusal.current = undefined;
        creating.current = true;
        const went = await keep.save(true).finally(() => {
          creating.current = false;
        });
        if (went) return undefined;
        return takenText(createRefusal.current) ?? failureText(createRefusal.current);
      },
    });
  };

  const removal = useRemoveDraft({
    root,
    kind: "query",
    path: current?.path ?? "",
    noun: "query",
    state:
      current?.draft === "removed"
        ? "removed"
        : current?.draft
          ? "draft"
          : current?.ownership === "code"
            ? "repository"
            : "deployed",
    onDone: (did) => {
      if (!current) return;
      if (did === "discarded" && current.draft === "new") {
        saved.reload();
        clearEditor();
        // The query is gone, and so is its place in the history: Back must not
        // return to an address that names it.
        navigate(location.pathname, { replace: true });
        return;
      }
      // The draft that renamed it is gone: the query is at the path it has deployed.
      if (did === "discarded" && current.renamedFrom) {
        const from = current.renamedFrom;
        setComing(from);
        setOpen(from);
        void saved.reload().finally(() => setComing(undefined));
        return;
      }
      // A discarded draft or a removal taken back: the query is as it is deployed, and
      // what was on screen is not the query's any more. A removal made opens as one.
      takeTheirs().catch(notify.error);
    },
  });

  // An address that names a query this workspace does not have. One just saved is not that, nor one
  // whose draft was deleted: its list has not yet come back with it.
  const awaited = open !== undefined && !listed && coming === open;
  const gone =
    open !== undefined &&
    saved.data !== undefined &&
    !listed &&
    !awaited &&
    savedAs.current !== open;
  // A refusal that points into the SQL is marked on its line (F6).
  const markers: Marker[] = refusal?.line
    ? [
        {
          line: refusal.line,
          column: refusal.column ?? 1,
          message: refusal.message,
          severity: "error",
        },
      ]
    : [];
  const rowsState: RowsState = {
    started,
    answer: result ? { ...result, tookMs: took } : undefined,
    refusal,
  };
  const insert = (name: string) => {
    if (removing || !maySql) return;
    insertAtCursor(sqlEditor, name, keep.value()?.sql ?? text, changeText);
  };

  const more = [
    ...(current || gone ? [{ label: "New query", onSelect: () => void go(undefined) }] : []),
    // Remove is a rare action, kept out of the way (POLISH-003, F9); taking a removal back is
    // offered on the notice that says it.
    ...(current && removal.offered && mayKeep && current.draft !== "removed"
      ? [
          {
            label: removal.words.button,
            danger: true,
            separated: Boolean(current || gone),
            onSelect: () => void removal.run(null),
          },
        ]
      : []),
  ];

  const name = current
    ? (current.title ?? current.path)
    : gone
      ? `There is no query at ${open}.`
      : awaited
        ? open
        : "A new query";
  // Why Save ▾'s choices cannot be taken now, said under each (F12).
  const saveRefusal =
    text.trim() === ""
      ? "Write the query first."
      : removing
        ? "It is removed in your drafts."
        : heldByCode
          ? "The repository owns it: take it over first."
          : awaited
            ? "The query is being read."
            : !ready
              ? "Its draft is being read."
              : undefined;
  const modelRefusal =
    text.trim() === ""
      ? "Write the query first."
      : parameters.length > 0
        ? `A model's SQL takes no parameters, and this query has ${counted(parameters.length, "parameter")}.`
        : undefined;
  const header = (
    <div className="shrink-0 border-line border-b">
      <PageHeader
        compact
        bar
        mono={Boolean(current && !current.title)}
        // A long name is cut, never wrapped mid-word, and says the whole path when pointed at.
        title={<span title={current ? current.path : undefined}>{name}</span>}
        state={
          // Each state is an item of its own: beside a long name it wraps, and never runs under
          // the buttons.
          <>
            {current && mayKeep ? (
              <ResourceIdentity
                root={root}
                link={link}
                row={{ path: current.path, kind: "query", ownership: current.ownership }}
                label="Name and path"
                pencil
                unsaved={keep.dirty}
                removing={removing}
                draft={keep}
                onDone={(path) => {
                  saved.reload();
                  if (path !== current.path) {
                    // The text on screen is the query's: it is not read back under its new path.
                    savedAs.current = path;
                    setOpen(path);
                  }
                }}
              />
            ) : null}
            {current?.draft ? (
              <span className="shrink-0">
                <DraftMark draft={current.draft} />
              </span>
            ) : null}
            {unkept ? <span className="shrink-0 text-meta text-ink-muted">Not saved</span> : null}
            <DraftPresence
              root={root}
              path={current?.path}
              editing={mayKeep && !removing}
              noun="query"
            />
          </>
        }
        actions={
          <>
            {mayRun ? (
              <LimitChip value={Math.min(limit, most)} most={most} onChange={setLimit} />
            ) : null}
            {mayKeep ? (
              // Save ▾ (#678, board 09): keep the query, or make a model of its SQL.
              <Menu
                label={
                  <>
                    <Save aria-hidden="true" size={14} /> Save{" "}
                    <ChevronDown aria-hidden="true" size={14} />
                  </>
                }
                ariaLabel="Save"
                align="end"
                wide
                triggerClassName="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-control border border-line-button px-2 text-body-sm font-medium text-ink hover:bg-hover pointer-coarse:h-8"
                items={[
                  {
                    label: current ? "Save query" : "Save query…",
                    icon: <Save aria-hidden="true" size={14} />,
                    keys: keysOf("save"),
                    description: saveRefusal ?? "Keep it under Saved queries to run again.",
                    disabled: saveRefusal !== undefined,
                    onSelect: () => void save(),
                  },
                  {
                    label: "Save as a model…",
                    icon: <Workflow aria-hidden="true" size={14} />,
                    description:
                      modelRefusal ?? "Builds a table from it and keeps it current in a pipeline.",
                    disabled: modelRefusal !== undefined,
                    onSelect: () => setAsModel(true),
                  },
                ]}
              />
            ) : null}
            {mayRun ? (
              <Button
                size="small"
                variant="primary"
                loading={busy}
                onClick={() => void run()}
                aria-keyshortcuts="Control+Enter Meta+Enter"
              >
                <Play aria-hidden="true" size={14} /> Run{" "}
                <span aria-hidden="true" className="hidden sm:inline">
                  <Kbd>{keysOf("run")}</Kbd>
                </span>
              </Button>
            ) : null}
            {more.length > 0 ? (
              <Menu
                label={<Ellipsis aria-hidden="true" size={16} />}
                ariaLabel={current ? `More for ${current.path}` : "More"}
                align="end"
                triggerClassName={iconClassesOf("quiet", "small")}
                items={more}
              />
            ) : null}
          </>
        }
      />
    </div>
  );

  // What a person should know before they write or save, each said once, in a line.
  const notices = (
    <>
      {gone ? (
        <Notice tone="attention">
          There is no saved query at {open}. It was discarded or removed, or the address is wrong.
          This is a new query.
        </Notice>
      ) : null}
      {removing ? (
        <Notice
          tone="attention"
          action={
            mayKeep ? (
              <Button size="small" onClick={(event) => void removal.run(event.currentTarget)}>
                {removal.words.button}
              </Button>
            ) : undefined
          }
        >
          This query is removed in your drafts. Nothing changes until that draft is deployed. The
          text shown is what is deployed now.
        </Notice>
      ) : null}
      {/* Someone who may not write SQL is told that once, below: running is what they miss first. */}
      {mayKeep || !schema.data || !maySql ? null : (
        <Notice tone="plain">
          {editable ? (
            <>
              You can run queries here but not keep them: that takes{" "}
              <PermissionTo permission="resource:write" />.
            </>
          ) : (
            <>
              Queries are written in a dev workspace and promoted to this one, so they are not saved
              here. They can be run by name once they are promoted.
            </>
          )}
        </Notice>
      )}
      {heldByCode && current ? (
        <TakeOverBar
          noun="query"
          name={current.path}
          how="code"
          onTakeOver={() => setTookOver(current.path)}
        />
      ) : null}
      {keep.clashed ? (
        <DraftClash
          what="query"
          {...(current ? { at: { root, path: current.path } } : {})}
          mine={() => text}
          onTake={takeTheirs}
        />
      ) : null}
      {maySql ? null : (
        <Notice tone="plain">
          Writing and running SQL takes <PermissionTo permission="sql:read" />.{" "}
          {byName
            ? "This query is deployed, so it can be run by name."
            : current
              ? "This query has changes that are not deployed, so it cannot be run by name yet."
              : "A query kept here and deployed can be run by name by anyone who may read its tables."}
        </Notice>
      )}
    </>
  );

  const values =
    parameters.length > 0 ? (
      <div className="flex shrink-0 flex-wrap gap-3 border-line border-b px-4 py-2">
        {parameters.map((one, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a parameter is its place, $1, $2, whatever it is called
          <div key={at} className="w-48">
            <TypedField
              name={`value-${at}`}
              label={one.label ?? one.name}
              type={one.type}
              value={typed[String(at)] ?? defaultText(one.default)}
              onChange={(value) => setTyped((now) => ({ ...now, [String(at)]: value }))}
              {...(one.type === "text" || one.type === "date" || one.type === "boolean"
                ? {}
                : { hint: one.type })}
              error={
                problems[String(at)] && (attempted || typed[String(at)] !== undefined)
                  ? problems[String(at)]
                  : undefined
              }
            />
          </div>
        ))}
      </div>
    ) : null;

  // What a saved query says of itself, and what each parameter is: a tab beside its rows.
  const details =
    (current && !removing) || (parameters.length > 0 && !removing) ? (
      <div className="flex max-w-3xl flex-col gap-5 px-3 py-3">
        {current ? (
          <TextField
            name="description"
            label="What it is for"
            required={false}
            maxLength={500}
            value={description}
            hint="Shown beside the query in the list, and to whoever finds it by name."
            onChange={(value) => edit({ description: value })}
          />
        ) : null}
        {parameters.map((one, at) => (
          <fieldset
            // biome-ignore lint/suspicious/noArrayIndexKey: a parameter is its place, $1, $2, whatever it is called
            key={at}
            className="m-0 grid min-w-0 gap-3 border-0 p-0 sm:grid-cols-2 lg:grid-cols-3"
          >
            <legend className="mb-2 font-mono text-code-sm">{`$${at + 1}`}</legend>
            <TextField
              name={`name-${at}`}
              label={`Name of parameter ${at + 1}`}
              required={false}
              maxLength={55}
              placeholder={`p${at + 1}`}
              value={one.name.startsWith("$") ? "" : one.name}
              hint="What whoever runs the query calls it."
              {...(about[at]?.name ? { error: about[at]?.name } : {})}
              onChange={(value) => change(at, { name: value === "" ? `$${at + 1}` : value })}
            />
            <SelectField
              name={`type-${at}`}
              label={`Type of parameter ${at + 1}`}
              options={QUERY_PARAMETER_TYPES.map((type) => ({ value: type, label: type }))}
              value={one.type}
              onChange={(type) => change(at, { type })}
            />
            <TextField
              name={`label-${at}`}
              label={`Label of parameter ${at + 1}`}
              required={false}
              maxLength={100}
              value={one.label ?? ""}
              hint="What the field is called. The name when empty."
              onChange={(value) => change(at, { label: value })}
            />
            <TypedField
              name={`default-${at}`}
              label={`Default of parameter ${at + 1}`}
              type={one.type}
              value={defaultText(one.default)}
              error={about[at]?.default}
              onChange={(value) => change(at, { default: value })}
            />
            <CheckboxField
              name={`required-${at}`}
              label={`Parameter ${at + 1} is needed`}
              checked={one.required === true}
              hint="A run with no value for it is refused."
              onChange={(on) => change(at, { required: on })}
            />
          </fieldset>
        ))}
        {listed ? (
          <section className="flex flex-col gap-2">
            <SectionLabel>Used by</SectionLabel>
            <ReferenceList root={root} link={link} kind="query" name={listed.path} />
          </section>
        ) : null}
      </div>
    ) : null;

  const columns = result?.columns ?? [];
  const rows = (
    <RowsTabs
      root={root}
      screen="queries"
      label="The query's result"
      tabs={[
        {
          id: "rows",
          label: "Rows",
          ...(rowsNote(rowsState) ? { note: rowsNote(rowsState) as string } : {}),
          content: (
            <RowsView
              state={rowsState}
              label="The query's result"
              empty="The query ran and gave no rows."
              onPlace={(at) => setReveal({ ...at, at: Date.now() })}
              idle={
                mayRun ? (
                  <>Write a query and {runHint("Run")} Drag a table or a column in from the left.</>
                ) : (
                  "Nothing has run."
                )
              }
            />
          ),
        },
        {
          id: "columns",
          label: "Columns",
          ...(result ? { count: columns.length } : {}),
          content: result ? (
            <ul className="m-0 flex list-none flex-col p-0">
              {columns.map((column) => (
                <li
                  key={column.name}
                  className="flex justify-between gap-3 border-line border-b px-3 py-1.5 text-body-sm"
                >
                  <span className="min-w-0 truncate font-mono text-code" title={column.name}>
                    {column.name}
                  </span>
                  <span className="shrink-0 text-ink-muted">{column.type}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 px-3 py-3 text-body-sm text-ink-muted">
              Run the query to see the columns it gives.
            </p>
          ),
        },
        ...(details ? [{ id: "details", label: "Details", content: details }] : []),
      ]}
    />
  );

  const sql = (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <ApplyingNotice applying={applying} />
      <div className="min-h-0 flex-1">
        <Suspense fallback={<Loading />}>
          <CodeEditor
            label="The query"
            handle={sqlEditor}
            language="sql"
            path={`queries/${open ?? "new"}.sql`}
            value={text}
            onChange={changeText}
            readOnly={removing || !maySql}
            height="100%"
            problems={markers}
            onRun={() => void run()}
            onSave={() => void save()}
            reveal={reveal}
          />
        </Suspense>
      </div>
    </div>
  );

  return (
    <WorkbenchFrame
      browser={
        <TableBrowser
          root={root}
          link={link}
          schema={schema}
          saved={{ of: saved, current: listed?.path, onOpen: (path) => void go(path) }}
          {...(removing || !maySql ? {} : { onInsert: insert })}
        />
      }
    >
      <section
        aria-label="The open query"
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas"
      >
        {header}
        <div className="flex shrink-0 flex-col gap-2 empty:hidden [&:not(:empty)]:px-4 [&:not(:empty)]:py-2">
          {notices}
        </div>
        {values}
        <SqlAndRows sql={sql} rows={rows} />
        <SaveAsModelDialog
          open={asModel}
          root={root}
          link={link}
          sql={keep.value()?.sql ?? text}
          query={current?.path}
          onClose={() => setAsModel(false)}
        />
      </section>
    </WorkbenchFrame>
  );
}
