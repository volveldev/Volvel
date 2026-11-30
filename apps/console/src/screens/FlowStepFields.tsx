import {
  ComboboxField,
  MultiSelectField,
  NumberField,
  type Option,
  SelectField,
  TextAreaField,
} from "@volvel/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useLoad } from "../api.ts";
import { useContractIndex, useFlowContracts } from "../kit/flowContracts.ts";
import { CelField } from "./CelField.tsx";
import {
  type BuilderRow,
  FieldBuilder,
  NEW_BUILDER_ROW,
  rowOfSchema,
  SCHEMA_KINDS,
  schemaRowOf,
} from "./FieldBuilder.tsx";
import { fieldsOf, problemsOf, schemaOf } from "./inputSchema.ts";

/**
 * Settings that more than one editor draws: the flow editor's inspector, the
 * editors of the trigger and schedule kinds, and the steps that wait. Each is
 * written once here, so the same setting reads and behaves the same everywhere.
 */

/** A list of options with the values already chosen that it does not offer, so choosing again never drops them. */
export const withCurrent = (options: Option[], value: readonly string[]): Option[] => [
  ...options,
  ...value
    .filter((one) => !options.some((option) => option.value === one))
    .map((one) => ({ value: one, label: one })),
];

// ----- How long -----

const UNITS: { seconds: number; one: string; many: string }[] = [
  { seconds: 1, one: "second", many: "seconds" },
  { seconds: 60, one: "minute", many: "minutes" },
  { seconds: 3600, one: "hour", many: "hours" },
  { seconds: 86400, one: "day", many: "days" },
];

/** The largest unit that a number of seconds is a whole number of. */
export function unitOf(seconds: number | undefined): number {
  if (!seconds) return 1;
  return [...UNITS].reverse().find((unit) => seconds % unit.seconds === 0)?.seconds ?? 1;
}

/**
 * A length of time as a number and a unit, kept as seconds. The unit stays the one
 * chosen while a number is typed; a value set from elsewhere (undo) is shown in the
 * largest unit it is whole in. Shared by Wait and an approval's time limit.
 */
export function DurationField({
  name,
  label,
  value,
  onChange,
  hint,
  required = true,
  max = 2592000,
}: {
  name: string;
  label: string;
  /** Seconds. */
  value: number | undefined;
  onChange: (seconds: number | undefined) => void;
  hint?: string | undefined;
  required?: boolean;
  /** The most it may be, in seconds. */
  max?: number;
}) {
  const [chosen, setChosen] = useState(() => unitOf(value));
  // A value that is not whole in the chosen unit is shown in one it is whole in.
  const unit = value !== undefined && value % chosen !== 0 ? unitOf(value) : chosen;
  const shown = value === undefined ? undefined : value / unit;
  const tooLong = value !== undefined && value > max;
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0">
      <legend className="mb-1 p-0 text-body-sm font-medium">
        {label}
        {required ? "" : " (optional)"}
      </legend>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <NumberField
            name={name}
            label="Amount"
            value={shown}
            min={1}
            step={1}
            required={required}
            error={
              tooLong
                ? `That is longer than the most allowed, ${Math.floor(max / 86400)} days.`
                : undefined
            }
            onChange={(amount) => onChange(amount === undefined ? undefined : amount * unit)}
          />
        </div>
        <div className="w-32 shrink-0">
          <SelectField
            name={`${name}-unit`}
            label="Unit"
            value={String(unit)}
            options={UNITS.map((one) => ({
              value: String(one.seconds),
              label: shown === 1 ? one.one : one.many,
            }))}
            onChange={(next) => {
              const seconds = Number(next);
              setChosen(seconds);
              if (value !== undefined) onChange((shown as number) * seconds);
            }}
          />
        </div>
      </div>
      {hint ? <p className="m-0 text-meta text-ink-muted">{hint}</p> : null}
    </fieldset>
  );
}

// ----- Expressions, one to a line -----

const lines = (text: string) => text.split("\n").map((line) => line.trim());
const kept = (text: string) => lines(text).filter(Boolean);

/**
 * Several expressions, one to a line. What is typed stays as typed; the list is
 * read from it on each key, and the text is tidied when the field is left or the
 * list is changed from elsewhere (undo).
 */
function ExpressionLines({
  name,
  label,
  hint,
  value,
  readOnly,
  onChange,
  error,
}: {
  name: string;
  label: string;
  hint: string;
  value: string[];
  readOnly?: boolean | undefined;
  onChange: (value: string[]) => void;
  error?: string | undefined;
}) {
  const [text, setText] = useState(value.join("\n"));
  useEffect(() => {
    setText((now) =>
      JSON.stringify(kept(now)) === JSON.stringify(value) ? now : value.join("\n"),
    );
  }, [value]);
  return (
    <TextAreaField
      name={name}
      label={label}
      rows={3}
      value={text}
      required={false}
      disabled={readOnly === true}
      hint={hint}
      {...(error ? { error } : {})}
      onChange={(next) => {
        setText(next);
        onChange(kept(next));
      }}
      onBlur={() => setText(kept(text).join("\n"))}
    />
  );
}

/** What a start is set to, whatever its kind. */
export type StartSettings = { type: string } & Record<string, unknown>;

/** The kinds of start that give their runs tags. */
const TAGGING_STARTS = ["schedule", "webhook", "event"];

/**
 * Changes what a start is: the settings it had are put on `shelf` under its kind, and when
 * it is changed back they return. A kind not seen before begins as `fresh` says, with the
 * tags carried over where it takes tags. The shelf lives as long as the step is open.
 */
export function switchStart(
  shelf: Map<string, StartSettings>,
  current: StartSettings,
  type: string,
  fresh: () => StartSettings,
): StartSettings {
  shelf.set(current.type, current);
  const back = shelf.get(type);
  if (back) return back;
  const made = fresh();
  const tags = current.tags;
  return Array.isArray(tags) && tags.length > 0 && TAGGING_STARTS.includes(type)
    ? { ...made, tags }
    : made;
}

/** The most tags a start may give a run. */
export const MAX_TAGS = 10;

/**
 * The tags each run of a start carries, worked out from what the start was given.
 * Shared by the starts of a flow (webhook, schedule, event) and the trigger and
 * schedule kinds, which write the same `tags`.
 */
export function TagsField({
  value,
  onChange,
  readOnly,
  given = "what it was given",
}: {
  value: string[] | undefined;
  onChange: (tags: string[] | undefined) => void;
  readOnly?: boolean | undefined;
  /** What `trigger` is for this start, in a few words. */
  given?: string;
}) {
  const tags = value ?? [];
  return (
    <ExpressionLines
      name="tags"
      label="Tags for each run (optional)"
      value={tags}
      readOnly={readOnly}
      hint={`One expression to a line, over trigger, ${given}. Each gives a tag for the run, such as 'order:' + string(trigger.id), and you can search runs by it. A tag is up to 64 characters of a-z, 0-9 and _.:-; one that fails is left out. Up to ${MAX_TAGS}.`}
      error={
        tags.length > MAX_TAGS
          ? `A start may give ${MAX_TAGS} tags at most. Remove ${tags.length - MAX_TAGS}.`
          : undefined
      }
      onChange={(next) => onChange(next.length > 0 ? next : undefined)}
    />
  );
}

// ----- An event as a start -----

/**
 * The event a start listens for, and the filter that picks the events that start
 * it. The filter sees `event` (its `name` and `payload`) and nothing else, so it
 * is not worked out against a run, which would show `trigger` and `steps` it can
 * never read.
 */
export function EventStartFields({
  events,
  event,
  filter,
  readOnly,
  onEvent,
  onFilter,
  between,
}: {
  /** Drawn between the event and the filter: what the chosen event carries. */
  between?: ReactNode;
  events: Option[];
  event: string | undefined;
  filter: string | undefined;
  readOnly?: boolean | undefined;
  onEvent: (event: string) => void;
  onFilter: (filter: string | undefined) => void;
}) {
  return (
    <>
      <ComboboxField
        label="Event"
        options={events}
        value={event || undefined}
        disabled={readOnly === true}
        empty="This workspace has no events yet."
        onChange={(value) => onEvent(value ?? "")}
      />
      {between}
      <CelField
        name="filter"
        field="trigger/filter"
        label="Only when (optional)"
        expect="bool"
        preview={false}
        value={filter ?? ""}
        required={false}
        disabled={readOnly === true}
        hint="An expression over event: event.name and event.payload, such as event.payload.amount > 100. It starts only when it gives true. Left empty, every event of this name starts it."
        onChange={(value) => onFilter(value === "" ? undefined : value)}
      />
    </>
  );
}

// ----- Who may decide an approval -----

/** The tenant's own address, from a workspace's. */
const tenantOf = (root: string) => root.split("/workspaces/")[0] as string;

/**
 * Who may decide an approval, beyond holding the permission to: members of the
 * groups chosen, or people bound to the roles chosen. A group is named by its key,
 * which never changes. Nothing chosen means anyone who holds `approval:write`.
 */
export function ApproversFields({
  root,
  value,
  onChange,
}: {
  root: string;
  value: { groups?: string[]; roles?: string[] } | undefined;
  onChange: (approvers: { groups?: string[]; roles?: string[] } | undefined) => void;
}) {
  const groups = useLoad<{ items: { key: string; name: string }[] }>(
    `${tenantOf(root)}/groups?limit=200`,
  );
  const roles = useLoad<{ items: { name: string; workspaceId?: string | null }[] }>(
    `${tenantOf(root)}/roles?limit=200`,
  );
  // A role the repository defines is a row for each workspace it is deployed to: this
  // workspace's are listed, once each, with the tenant's own.
  const here = root.split("/workspaces/")[1];
  const roleNames = [
    ...new Set(
      (roles.data?.items ?? [])
        .filter((one) => !one.workspaceId || one.workspaceId === here)
        .map((one) => one.name),
    ),
  ];
  const chosen = { groups: value?.groups ?? [], roles: value?.roles ?? [] };
  const put = (next: { groups: string[]; roles: string[] }) =>
    onChange(
      next.groups.length === 0 && next.roles.length === 0
        ? undefined
        : {
            ...(next.groups.length > 0 ? { groups: next.groups } : {}),
            ...(next.roles.length > 0 ? { roles: next.roles } : {}),
          },
    );
  const loading = groups.loading || roles.loading;
  const failed = groups.error || roles.error;
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
      <legend className="mb-1 p-0 text-body-sm font-medium">Who may decide</legend>
      <p className="m-0 text-meta text-ink-muted">
        {chosen.groups.length + chosen.roles.length === 0
          ? "Anyone who holds the approval permission may decide. Choose groups or roles to narrow it."
          : "Only a member of one of these groups, or someone with one of these roles, who also holds the approval permission."}
      </p>
      {failed ? (
        <p role="alert" className="m-0 text-body-sm text-danger">
          The groups and roles could not be loaded. Reload the page, or ask a tenant admin to check
          that you may see them.
        </p>
      ) : null}
      <MultiSelectField
        label="Groups"
        options={withCurrent(
          (groups.data?.items ?? []).map((one) => ({
            value: one.key,
            label: one.key,
            ...(one.name !== one.key ? { hint: one.name } : {}),
          })),
          chosen.groups,
        )}
        value={chosen.groups}
        {...(loading ? { placeholder: "Loading…" } : {})}
        empty="This tenant has no groups yet."
        hint="Named by key, so renaming a group does not change who may decide."
        onChange={(next) => put({ ...chosen, groups: next })}
      />
      <MultiSelectField
        label="Roles"
        options={withCurrent(
          roleNames.map((name) => ({ value: name, label: name })),
          chosen.roles,
        )}
        value={chosen.roles}
        {...(loading ? { placeholder: "Loading…" } : {})}
        empty="This tenant has no roles yet."
        onChange={(next) => put({ ...chosen, roles: next })}
      />
    </fieldset>
  );
}

// ----- What a step hands its script -----

export interface Grants {
  connections?: string[];
  tables?: string[];
  events?: string[];
}

const TAKEN: Record<string, { field: keyof Grants; label: string; noun: string }> = {
  connection: { field: "connections", label: "Connections it may use", noun: "connections" },
  table: { field: "tables", label: "Tables it may read", noun: "tables" },
  event: { field: "events", label: "Events it may publish", noun: "events" },
};

/**
 * What a script step reaches, in one line: what the script declares for itself (read from its
 * contract) and what the step hands it. Only a script that asks to be handed more (`takes`) gets
 * a picker, one for each kind it lists. Picks made in a script's own fields add to these.
 */
export function ReachesFields({
  root,
  script,
  takes,
  value,
  choices,
  onChange,
}: {
  root: string;
  script: string;
  /** The kinds the script lets the flow choose: a connection, a table, an event. */
  takes: readonly string[];
  value: Grants | undefined;
  choices: { connections: Option[]; tables: Option[]; events: Option[] };
  onChange: (grants: Grants | undefined) => void;
}) {
  const contracts = useFlowContracts(root);
  const index = useContractIndex(contracts.data);
  const declared = index.script.get(script)?.uses;
  const current = value ?? {};
  const put = (field: keyof Grants, next: string[]) => {
    const merged: Grants = { ...current, [field]: next };
    for (const key of Object.keys(merged) as (keyof Grants)[]) {
      if ((merged[key] ?? []).length === 0) delete merged[key];
    }
    onChange(Object.keys(merged).length > 0 ? merged : undefined);
  };
  const unique = (...lists: (readonly string[] | undefined)[]) => [
    ...new Set(lists.flatMap((list) => list ?? [])),
  ];
  const reached: { name: string; noun: string }[] = [
    ...unique(declared?.connections, current.connections).map((name) => ({
      name,
      noun: "connection",
    })),
    ...unique(declared?.connectionGroups).map((name) => ({ name, noun: "connection group" })),
    ...unique(declared?.tables, current.tables).map((name) => ({ name, noun: "table" })),
    ...unique(declared?.events, current.events).map((name) => ({ name, noun: "event" })),
    ...unique(declared?.sources).map((name) => ({ name, noun: "source" })),
    ...unique(declared?.secrets).map((name) => ({ name, noun: "secret" })),
    ...unique(declared?.variables).map((name) => ({ name, noun: "variable" })),
  ];
  const kinds = takes.filter((kind) => kind in TAKEN);
  return (
    <div className="flex min-w-0 flex-col gap-3" data-reaches="">
      {contracts.loading && !contracts.data ? (
        <p className="m-0 text-meta text-ink-muted" role="status">
          Reading what the script declares…
        </p>
      ) : contracts.error && !contracts.data ? (
        <p className="m-0 text-meta text-danger" role="alert">
          Could not read what the script declares. {contracts.error.message}{" "}
          <button
            type="button"
            onClick={() => void contracts.reload()}
            className="cursor-pointer bg-transparent p-0 text-action underline underline-offset-2"
          >
            Try again
          </button>
        </p>
      ) : reached.length === 0 ? (
        <p className="m-0 text-body-sm text-ink">Reaches nothing outside the flow.</p>
      ) : (
        <p className="m-0 break-words text-body-sm text-ink">
          {reached.map((one, at) => (
            <span key={`${one.noun}:${one.name}`}>
              {at > 0 ? <span className="text-ink-subtle"> · </span> : null}
              <span className="break-words font-mono text-code">{one.name}</span> {one.noun}
            </span>
          ))}
        </p>
      )}
      <p className="m-0 text-meta text-ink-muted">
        {kinds.length > 0
          ? "Read from what the script declares. Add more only if it needs them."
          : "Read from what the script declares. It reaches nothing else."}
      </p>
      {kinds.map((kind) => {
        const one = TAKEN[kind] as (typeof TAKEN)[string];
        const field = one.field as "connections" | "tables" | "events";
        return (
          <MultiSelectField
            key={kind}
            label={one.label}
            options={withCurrent(choices[field], current[field] ?? [])}
            value={current[field] ?? []}
            empty={`This workspace has no ${one.noun} yet.`}
            onChange={(next) => put(field, next)}
          />
        );
      })}
    </div>
  );
}

// ----- What a manual start takes -----

const textOf = (schema: Record<string, unknown> | undefined) =>
  schema === undefined ? "" : JSON.stringify(schema, null, 2);

/** What is wrong with text meant as a schema, or nothing when it is a JSON object. */
function problemOf(text: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
      return 'A schema is a JSON object, such as { "type": "object" }.';
    return undefined;
  } catch (error) {
    return `This is not JSON yet, so the schema is not saved: ${error instanceof Error ? error.message : "it does not parse"}.`;
  }
}

/**
 * The JSON Schema the input of a manual start must match, as a builder of fields (the same rows a
 * form start has) with the schema as JSON behind "Edit as JSON Schema". It draws the Start form,
 * and the tool an agent is given. What is typed in the JSON stays as typed; it is saved once it is
 * JSON that is an object, and said not to be until then. What the builder does not edit (`$schema`,
 * a pattern) is kept, so a change made in the builder loses nothing.
 */
export function InputSchemaField({
  value,
  onChange,
  kept,
  heading = "What it takes, field by field",
}: {
  value: Record<string, unknown> | undefined;
  onChange: (schema: Record<string, unknown> | undefined) => void;
  /**
   * Where the text that is not a schema yet is kept while another step is open, by the host
   * (this field is drawn again when its step is chosen again). Nothing is kept for text that is saved.
   */
  kept?: { get: () => string | undefined; set: (text: string | undefined) => void };
  heading?: string;
}) {
  const [text, setText] = useState(kept?.get() ?? textOf(value));
  const [problem, setProblem] = useState<string | undefined>(() => {
    const unsaved = kept?.get();
    return unsaved === undefined ? undefined : problemOf(unsaved);
  });
  const shown = fieldsOf(value);
  const [rows, setRows] = useState<BuilderRow[]>(() =>
    "rows" in shown ? shown.rows.map(rowOfSchema) : [],
  );
  // What the schema holds that the form does not edit (its title, `$schema`) is kept as it is.
  const title = "rows" in shown ? shown.title : undefined;
  const extras = "rows" in shown ? shown.extras : {};
  const made = (next: BuilderRow[]) => schemaOf(next.map(schemaRowOf), title, extras);
  const problems = problemsOf(rows.map(schemaRowOf));
  // A schema changed from elsewhere (undo) is the one shown. Not when drawn: then what was kept is.
  const drawn = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `kept` is the host's, and changes each draw
  useEffect(() => {
    if (!drawn.current) {
      drawn.current = true;
      return;
    }
    // The rows follow the schema, unless they are what made it (or are not a schema yet).
    const next = fieldsOf(value);
    if ("rows" in next) {
      setRows((now) =>
        problemsOf(now.map(schemaRowOf)).size > 0 ||
        JSON.stringify(schemaOf(now.map(schemaRowOf), next.title, next.extras)) ===
          JSON.stringify(value)
          ? now
          : next.rows.map(rowOfSchema),
      );
    }
    setText((now) => {
      try {
        const same =
          now.trim() === ""
            ? value === undefined
            : JSON.stringify(JSON.parse(now)) === JSON.stringify(value);
        if (same) return now;
      } catch {
        // What is typed is not JSON yet, and the saved schema is the older one.
      }
      setProblem(undefined);
      kept?.set(undefined);
      return textOf(value);
    });
  }, [value]);
  const read = (next: string) => {
    setText(next);
    const wrong = next.trim() === "" ? undefined : problemOf(next);
    setProblem(wrong);
    kept?.set(wrong === undefined ? undefined : next);
    if (wrong !== undefined) return;
    onChange(next.trim() === "" ? undefined : (JSON.parse(next) as Record<string, unknown>));
  };
  /** The form wrote: the JSON box shows what it made, once the rows make a schema. */
  const write = (next: BuilderRow[]) => {
    setRows(next);
    if (problemsOf(next.map(schemaRowOf)).size > 0) return;
    const schema = made(next);
    setText(textOf(schema));
    setProblem(undefined);
    kept?.set(undefined);
    onChange(schema);
  };
  const cannot = "why" in shown ? shown.why : undefined;
  const [json, setJson] = useState(cannot !== undefined || problem !== undefined);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {cannot !== undefined ? (
        <p className="m-0 text-body-sm text-ink-muted" role="note">
          The form cannot show this schema. {cannot} Edit the JSON below.
        </p>
      ) : (
        <>
          {problem !== undefined ? (
            <p className="m-0 text-meta text-ink-muted">
              The JSON below is not valid yet. The fields show the schema that is saved, and come
              back to use when the JSON is valid.
            </p>
          ) : null}
          {problems.size > 0 ? (
            <p className="m-0 text-meta text-ink-muted" role="note">
              The JSON below keeps the last schema that was saved until each field has a name of its
              own and limits that fit.
            </p>
          ) : null}
          <FieldBuilder
            rows={rows}
            kinds={SCHEMA_KINDS}
            limits
            problems={problems}
            heading={heading}
            disabled={problem !== undefined}
            empty="No fields: any object is accepted. Add a field to say what it must hold."
            fresh={() => ({ ...NEW_BUILDER_ROW, keep: { extras: {} } })}
            onChange={write}
          />
        </>
      )}
      <div className="flex justify-end">
        <button
          type="button"
          className="cursor-pointer border-0 bg-transparent p-0 text-body-sm text-action underline"
          aria-expanded={json || cannot !== undefined}
          onClick={() => setJson((now) => !now)}
          disabled={cannot !== undefined}
        >
          Edit as JSON Schema
        </button>
      </div>
      <div hidden={!(json || cannot !== undefined)}>
        <JsonBox
          text={text}
          problem={problem}
          onChange={read}
          onBlur={() => {
            if (problem === undefined && text.trim() !== "") setText(textOf(value));
          }}
        />
      </div>
    </div>
  );
}

function JsonBox({
  text,
  problem,
  onChange,
  onBlur,
}: {
  text: string;
  problem: string | undefined;
  onChange: (text: string) => void;
  onBlur: () => void;
}) {
  return (
    <TextAreaField
      name="input-schema"
      label="What it takes, as JSON Schema (optional)"
      rows={8}
      value={text}
      required={false}
      hint="Input given when the flow is started by hand, from the API, by an agent or as a sub-flow must match it. It draws the Start form and the tool an agent is given. Without one, any object is accepted."
      {...(problem ? { error: problem } : {})}
      onChange={onChange}
      onBlur={onBlur}
    />
  );
}
