import type { FormField } from "@volvel/manifest";
import {
  Button,
  Dialog,
  LIFTED,
  MoveButtons,
  NumberField,
  type Option,
  Popover,
  SelectField,
  Switch,
  TextField,
  useKeys,
  useLast,
  useSortable,
} from "@volvel/ui";
import {
  Braces,
  Calendar,
  Check,
  ChevronRight,
  Database,
  Ellipsis,
  GripVertical,
  Hash,
  Info,
  List,
  Plus,
  Type,
  X,
} from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useWide } from "../kit/layout.tsx";
import type { ItemType, SchemaRow } from "./inputSchema.ts";

/**
 * The fields of a start, as a list: one row each (label, `trigger · name`, the kind of answer),
 * and the row opens its editor beside it (a sheet on a phone), where the kind of answer is chosen
 * from tiles and the question that follows changes with it. One builder for the shapes a start's
 * input is stored in, a JSON Schema (a by-hand start, a webhook's body) and a list of form fields
 * (a form start). `rowOfSchema`/`schemaRowOf` and `rowOfForm`/`formFieldOf` go between what the
 * builder draws and what each start saves, and neither changes how it is saved.
 */

export type Kind =
  | "text"
  | "textarea"
  | "email"
  | "number"
  | "integer"
  | "date"
  | "pick"
  | "boolean"
  | "id"
  | "rowOf"
  | "list";

/** The kind as the small tag at the end of its row. */
const KIND_TAG: Record<Kind, string> = {
  text: "text",
  textarea: "long text",
  email: "email",
  number: "number",
  integer: "whole number",
  date: "date",
  pick: "pick one",
  boolean: "yes/no",
  id: "id",
  rowOf: "row id",
  list: "list",
};

export const KIND_WORDS: Record<Kind, string> = {
  text: "Text",
  textarea: "Several lines",
  email: "Email",
  number: "Number",
  integer: "Whole number",
  date: "Date",
  pick: "Pick one",
  boolean: "Yes or no",
  id: "Id",
  rowOf: "Row of a table",
  list: "List",
};

/** The tiles of the kinds of answer, in the design's order; the rest are under More…. */
const TILES: { kind: Kind; label: string; icon: typeof Type }[] = [
  { kind: "text", label: "Text", icon: Type },
  { kind: "number", label: "Number", icon: Hash },
  { kind: "integer", label: "Whole no.", icon: Hash },
  { kind: "boolean", label: "Yes/no", icon: Check },
  { kind: "date", label: "Date", icon: Calendar },
  { kind: "pick", label: "Pick one", icon: List },
  { kind: "rowOf", label: "Row of", icon: Database },
  { kind: "list", label: "List", icon: Braces },
];
const TILED = new Set(TILES.map((one) => one.kind));

/** As long as an editor takes to leave (`motion-slow` and a little more). */
const CLOSING_MS = 280;

/** What a by-hand start's input offers. `id` is a text that is a UUID: shown for a schema that has one. */
export const SCHEMA_KINDS: Kind[] = [
  "text",
  "number",
  "integer",
  "boolean",
  "date",
  "pick",
  "rowOf",
  "list",
  "email",
  "textarea",
];
/** What a form start offers: the seven its storage can hold. No row of a table, no list. */
export const FORM_KINDS: Kind[] = [
  "text",
  "textarea",
  "email",
  "number",
  "date",
  "pick",
  "boolean",
];

const ITEM_WORDS: Record<ItemType, string> = {
  string: "text",
  number: "numbers",
  integer: "whole numbers",
};

export interface BuilderRow {
  name: string;
  label: string;
  kind: Kind;
  required: boolean;
  help: string;
  options: string[];
  min: number | undefined;
  max: number | undefined;
  /** The table a row of a table is of. */
  table?: string | undefined;
  /** What a list holds. */
  item?: ItemType | undefined;
  /** What the storage holds that the builder does not edit. Carried through, never read here. */
  keep?: unknown;
}

export const NEW_BUILDER_ROW: BuilderRow = {
  name: "",
  label: "",
  kind: "text",
  required: false,
  help: "",
  options: [],
  min: undefined,
  max: undefined,
};

// ----- A schema's rows -----

const FORMAT_KIND: Record<string, Kind> = { date: "date", email: "email", uuid: "id" };

/** What a schema row keeps that the builder does not edit: a format of the kind it was read as. */
interface SchemaKeep {
  format?: string | undefined;
  /** The kind the format belongs to: changed to another kind, the format goes. */
  formatOf?: Kind | undefined;
  extras: Record<string, unknown>;
}

export function rowOfSchema(row: SchemaRow): BuilderRow {
  const kind: Kind =
    row.type === "array"
      ? "list"
      : row.type === "string"
        ? row.rowOf
          ? "rowOf"
          : row.options
            ? "pick"
            : (FORMAT_KIND[row.format ?? ""] ?? "text")
        : row.type === "boolean"
          ? "boolean"
          : row.type;
  const keepsFormat = kind === "text" || kind === "rowOf";
  return {
    name: row.name,
    label: row.title,
    kind,
    required: row.required,
    help: row.description,
    options: row.options ?? [],
    min: row.min,
    max: row.max,
    ...(row.rowOf ? { table: row.rowOf } : {}),
    ...(row.item ? { item: row.item } : {}),
    keep: {
      format: keepsFormat ? row.format : undefined,
      formatOf: keepsFormat && row.format ? kind : undefined,
      extras: row.extras,
    } satisfies SchemaKeep,
  };
}

export function schemaRowOf(row: BuilderRow): SchemaRow {
  const keep = (row.keep ?? { extras: {} }) as SchemaKeep;
  const text = ["text", "email", "date", "pick", "id", "textarea", "rowOf"].includes(row.kind);
  const limits = limitsOf(row.kind) !== "none";
  return {
    name: row.name,
    type: text
      ? "string"
      : row.kind === "list"
        ? "array"
        : (row.kind as "number" | "integer" | "boolean"),
    required: row.required,
    description: row.help,
    title: row.label,
    min: limits ? row.min : undefined,
    max: limits ? row.max : undefined,
    format:
      row.kind === "email"
        ? "email"
        : row.kind === "date"
          ? "date"
          : row.kind === "id"
            ? "uuid"
            : keep.formatOf === row.kind || (keep.formatOf === undefined && row.kind === "text")
              ? keep.format
              : undefined,
    options: row.kind === "pick" ? row.options : undefined,
    ...(row.kind === "rowOf" && row.table ? { rowOf: row.table } : {}),
    ...(row.kind === "list" ? { item: row.item ?? "string" } : {}),
    // A list of rows read from the schema keeps its table.
    ...(row.kind === "list" && row.table && (row.item ?? "string") === "string"
      ? { rowOf: row.table }
      : {}),
    extras: keep.extras,
  };
}

// ----- A form's rows -----

const FORM_KIND: Record<FormField["type"], Kind> = {
  text: "text",
  textarea: "textarea",
  email: "email",
  number: "number",
  date: "date",
  select: "pick",
  checkbox: "boolean",
};
const FORM_TYPE: Partial<Record<Kind, FormField["type"]>> = {
  text: "text",
  textarea: "textarea",
  email: "email",
  number: "number",
  date: "date",
  pick: "select",
  boolean: "checkbox",
};

export function rowOfForm(field: FormField): BuilderRow {
  return {
    name: field.name,
    label: field.label,
    kind: FORM_KIND[field.type],
    required: field.required === true,
    help: field.help ?? "",
    options: field.options ?? [],
    min: undefined,
    max: undefined,
  };
}

export function formFieldOf(row: BuilderRow): FormField {
  const type = FORM_TYPE[row.kind] ?? "text";
  return {
    name: row.name,
    label: row.label,
    type,
    ...(row.required ? { required: true } : {}),
    ...(row.help ? { help: row.help } : {}),
    ...(type === "select"
      ? { options: row.options.length > 0 ? row.options : ["One", "Two"] }
      : {}),
  };
}

// ----- What each row says of itself -----

/** Which limits a kind has: of length, of size, or none. A change from one to another clears them. */
const limitsOf = (kind: Kind) =>
  kind === "number" || kind === "integer"
    ? "size"
    : kind === "boolean" ||
        kind === "pick" ||
        kind === "date" ||
        kind === "rowOf" ||
        kind === "list" ||
        kind === "id"
      ? "none"
      : "length";

/** The line under a row's name: what makes it more than its kind. */
function aboutRow(row: BuilderRow): string {
  if (row.kind === "pick" && row.options.length > 0) return row.options.join(", ");
  if (row.kind === "rowOf") return row.table ? `a row of ${row.table}` : "a row of a table";
  if (row.kind === "list") return `a list of ${ITEM_WORDS[row.item ?? "string"]}`;
  return "";
}

/** The limits a row has, in a few words: "3 to 40 characters", "at most 12". */
function limitWords(row: BuilderRow): string {
  const unit = limitsOf(row.kind) === "length" ? " characters" : "";
  if (row.min !== undefined && row.max !== undefined) return `${row.min} to ${row.max}${unit}`;
  if (row.min !== undefined) return `At least ${row.min}${unit}`;
  if (row.max !== undefined) return `At most ${row.max}${unit}`;
  return "None";
}

/** A name for the flow from a label: "Stock line" is `stock_line`. */
export const nameOfLabel = (label: string): string => {
  const name = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return /^[0-9]/.test(name) ? `field_${name}` : name;
};

/** The rows with the one at `from` put at `to`: what a drag, Alt+↑/↓ and the move buttons do. */
export function moveRow<T>(rows: readonly T[], from: number, to: number): T[] {
  if (from === to || to < 0 || to >= rows.length) return [...rows];
  const next = [...rows];
  const [taken] = next.splice(from, 1);
  next.splice(to, 0, taken as T);
  return next;
}

/** The list of values a pick offers: type one, press Enter or a comma. */
function TagList({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const [text, setText] = useState("");
  const add = () => {
    const parts = text
      .split(",")
      .map((one) => one.trim())
      .filter((one) => one !== "" && !value.includes(one));
    if (parts.length > 0) onChange([...value, ...new Set(parts)]);
    setText("");
  };
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-body-sm font-medium">
        {label}
      </label>
      <ul className="m-0 flex list-none flex-wrap gap-1 p-0">
        {value.map((one) => (
          <li
            key={one}
            className="inline-flex max-w-full items-center gap-1 rounded-control bg-selected px-1.5 py-0.5 text-meta"
          >
            <span className="min-w-0 break-all">{one}</span>
            <button /* button-look: a value in a chip, pressed to remove it; the chip carries the outline */
              type="button"
              className="inline-flex cursor-pointer border-0 bg-transparent p-0 text-ink-muted"
              aria-label={`Remove ${one} from ${label}`}
              onClick={() => onChange(value.filter((other) => other !== one))}
            >
              <X aria-hidden="true" size={14} />
            </button>
          </li>
        ))}
      </ul>
      <input
        id={id}
        value={text}
        placeholder="Type a value and press Enter"
        className="min-w-0 rounded-control border border-line bg-field px-2 py-1.5 text-body-sm"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === ",") {
            event.preventDefault();
            add();
          } else if (event.key === "Backspace" && text === "" && value.length > 0) {
            onChange(value.slice(0, -1));
          }
        }}
        onBlur={add}
      />
    </div>
  );
}

/** The kind of answer, as tiles: one choice, with the arrow keys. More… holds the rest. */
function KindTiles({
  kinds,
  value,
  onChange,
}: {
  kinds: readonly Kind[];
  value: Kind;
  onChange: (kind: Kind) => void;
}) {
  const name = useId();
  const more = kinds.filter((one) => !TILED.has(one));
  const tiles = [
    ...TILES.filter((one) => kinds.includes(one.kind)),
    ...(more.length > 0
      ? [{ kind: (more.includes(value) ? value : more[0]) as Kind, label: "More…", icon: Ellipsis }]
      : []),
  ];
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
      <legend className="mb-1.5 p-0 text-body-sm text-ink-muted">Kind of answer</legend>
      <div className="grid grid-cols-3 gap-1.5">
        {tiles.map(({ kind, label, icon: Icon }) => {
          const chosen = label === "More…" ? !TILED.has(value) : value === kind;
          return (
            <label
              key={label}
              className={`flex min-h-12 min-w-0 sm:min-h-11 cursor-pointer items-center gap-1.5 rounded-control border px-2 text-body-sm has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring ${
                chosen
                  ? "border-action-ink bg-selected text-ink"
                  : "border-line text-ink-muted hover:bg-hover hover:text-ink"
              }`}
            >
              <input
                type="radio"
                name={name}
                value={label}
                checked={chosen}
                className="sr-only"
                onChange={() => onChange(kind)}
              />
              <Icon aria-hidden="true" size={14} className="shrink-0" />
              <span className="min-w-0 truncate">{label}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** One row of the editor's box: a label, its value, and what it opens under it. */
function EditorRow({
  label,
  value,
  icon,
  open,
  onOpen,
  children,
}: {
  label: string;
  value: ReactNode;
  icon?: ReactNode;
  open: boolean;
  onOpen: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col">
      <button /* button-look: a row that opens and closes what is under it */
        type="button"
        aria-expanded={open}
        onClick={onOpen}
        className="flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-3 bg-transparent px-3 py-2 text-left hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <span className="shrink-0 text-body-sm text-ink-muted">{label}</span>
        <span className="flex min-w-0 flex-1 items-center justify-end gap-2 text-right text-body-sm text-ink">
          {icon ? <span className="shrink-0 text-ink-muted">{icon}</span> : null}
          <span className="min-w-0 truncate">{value}</span>
        </span>
        <ChevronRight
          size={14}
          aria-hidden
          className={`shrink-0 text-ink-muted transition-transform motion-base ${open ? "rotate-90" : ""}`}
        />
      </button>
      {open ? <div className="flex min-w-0 flex-col gap-3 px-3 pb-3">{children}</div> : null}
    </div>
  );
}

interface EditorProps {
  row: BuilderRow;
  n: number;
  count: number;
  kinds: readonly Kind[];
  limits: boolean;
  problem: string | undefined;
  /** How later steps read a field: `trigger · line`. */
  readAs: (name: string) => string;
  /** Renaming a field rewrites the steps that read it. */
  renames: boolean;
  tables: Option[] | undefined;
  minRows: number;
  /** The field was added in this editor: its name follows its label until it is typed. */
  added: boolean;
  cleanName: (name: string) => string;
  onChange: (patch: Partial<BuilderRow>) => void;
  onRename: (to: string) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}

/** One field's editor (board 9, middle): its label, its name, the kind of answer and what follows from it. */
function FieldEditor(props: EditorProps) {
  const { row, n, kinds, limits, problem, tables, onChange } = props;
  const id = useId();
  const [name, setName] = useState(row.name);
  const [typedName, setTypedName] = useState(!props.added);
  const [open, setOpen] = useState<"help" | "limits" | undefined>(undefined);
  const labelBox = useRef<HTMLDivElement>(null);
  // The editor opens on its label: a field just added is named by it too.
  useEffect(() => {
    const frame = requestAnimationFrame(() => labelBox.current?.querySelector("input")?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  // The name shown follows the field when it changes from elsewhere (undo, or the label).
  useEffect(() => setName(row.name), [row.name]);
  const commitName = () => {
    const to = props.cleanName(name.trim());
    if (to === row.name) return;
    if (props.added) onChange({ name: to });
    else props.onRename(to);
  };
  const changeKind = (kind: Kind) =>
    onChange({
      kind,
      ...(limitsOf(kind) !== limitsOf(row.kind) ? { min: undefined, max: undefined } : {}),
      ...(kind === "pick" && row.options.length === 0 ? { options: ["One", "Two"] } : {}),
      ...(kind === "rowOf" && !row.table && tables?.[0] ? { table: tables[0].value } : {}),
    });
  const sized = limitsOf(row.kind) === "size";
  const more = kinds.filter((one) => !TILED.has(one));
  return (
    <div data-field-editor="" className="flex min-w-0 flex-col gap-3">
      <div ref={labelBox} className="contents">
        <TextField
          name={`${id}-label`}
          label="Label on the form"
          value={row.label}
          required={false}
          onChange={(label) =>
            onChange({
              label,
              // A new field is named after its label, until its name is typed.
              ...(props.added && !typedName ? { name: props.cleanName(nameOfLabel(label)) } : {}),
            })
          }
        />
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the name is committed when it is left */}
      <div
        className="flex min-w-0 flex-col"
        onBlur={(event) => {
          if ((event.target as HTMLElement).getAttribute("name") === `${id}-name`) commitName();
        }}
      >
        <TextField
          name={`${id}-name`}
          label="Name in the flow"
          value={name}
          required
          hint={
            name
              ? `Read as ${props.readAs(name)}.${props.renames && !props.added ? " Renaming updates every step that reads it." : ""}`
              : "What later steps read it as."
          }
          {...(problem ? { error: problem } : {})}
          onChange={(next) => {
            setTypedName(true);
            setName(next);
            if (props.added) onChange({ name: props.cleanName(next) });
          }}
          onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commitName();
            } else if (event.key === "Escape" && name !== row.name) {
              // Escape puts the name back, and leaves the editor open.
              event.preventDefault();
              event.stopPropagation();
              setName(row.name);
            }
          }}
        />
      </div>
      <KindTiles kinds={kinds} value={row.kind} onChange={changeKind} />
      {row.kind === "pick" ? (
        <TagList
          id={`${id}-options`}
          label="Choices"
          value={row.options}
          onChange={(options) => onChange({ options })}
        />
      ) : null}
      {row.kind === "rowOf" ? (
        tables === undefined ? (
          <p className="m-0 text-meta text-ink-muted" role="status">
            Reading the workspace's tables…
          </p>
        ) : tables.length === 0 && !row.table ? (
          <p className="m-0 text-body-sm text-ink-muted">
            This workspace has no tables. Make one in Data.
          </p>
        ) : (
          <SelectField
            name={`${id}-table`}
            label="Row of which table"
            value={row.table ?? ""}
            options={[
              ...(row.table ? [] : [{ value: "", label: "Choose a table" }]),
              ...tables,
              ...(row.table && !tables.some((one) => one.value === row.table)
                ? [{ value: row.table, label: `${row.table} (not in this workspace)` }]
                : []),
            ]}
            onChange={(table) => onChange({ table: table || undefined })}
          />
        )
      ) : null}
      {row.kind === "list" ? (
        <SelectField
          name={`${id}-item`}
          label="A list of"
          value={row.item ?? "string"}
          options={(Object.keys(ITEM_WORDS) as ItemType[]).map((one) => ({
            value: one,
            label: ITEM_WORDS[one].charAt(0).toUpperCase() + ITEM_WORDS[one].slice(1),
          }))}
          onChange={(item) => onChange({ item: item as ItemType })}
        />
      ) : null}
      {!TILED.has(row.kind) && more.length > 0 ? (
        <SelectField
          name={`${id}-more`}
          label="Which kind"
          value={row.kind}
          options={(more.includes(row.kind) ? more : [...more, row.kind]).map((one) => ({
            value: one,
            label: KIND_WORDS[one],
          }))}
          onChange={(kind) => changeKind(kind as Kind)}
        />
      ) : null}
      {limits && sized ? (
        <div className="grid grid-cols-2 gap-2">
          <NumberField
            name={`${id}-min`}
            label="Smallest"
            value={row.min}
            required={false}
            onChange={(min) => onChange({ min })}
          />
          <NumberField
            name={`${id}-max`}
            label="Largest"
            value={row.max}
            required={false}
            onChange={(max) => onChange({ max })}
          />
        </div>
      ) : null}
      <div className="flex min-w-0 flex-col divide-y divide-line rounded-panel border border-line">
        <div className="flex min-h-11 items-center px-3">
          <div className="min-w-0 flex-1">
            <Switch
              name={`${id}-required`}
              label="Required"
              checked={row.required}
              onChange={(required) => onChange({ required })}
            />
          </div>
        </div>
        <EditorRow
          label="Help text"
          icon={<Info size={14} aria-hidden />}
          value={row.help || "None"}
          open={open === "help"}
          onOpen={() => setOpen((was) => (was === "help" ? undefined : "help"))}
        >
          <TextField
            name={`${id}-help`}
            label="Help text"
            labelHidden
            value={row.help}
            required={false}
            hint="Shown beside the field on the Start form."
            onChange={(help) => onChange({ help })}
          />
        </EditorRow>
        {limits && limitsOf(row.kind) === "length" ? (
          <EditorRow
            label="Limits"
            icon={<Ellipsis size={14} aria-hidden />}
            value={limitWords(row)}
            open={open === "limits"}
            onOpen={() => setOpen((was) => (was === "limits" ? undefined : "limits"))}
          >
            <div className="grid grid-cols-2 gap-2">
              <NumberField
                name={`${id}-shortest`}
                label="Shortest"
                value={row.min}
                required={false}
                onChange={(min) => onChange({ min })}
              />
              <NumberField
                name={`${id}-longest`}
                label="Longest"
                value={row.max}
                required={false}
                onChange={(max) => onChange({ max })}
              />
            </div>
          </EditorRow>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1">
          <MoveButtons
            label={row.label || row.name || `field ${n}`}
            at={n - 1}
            count={props.count}
            onMove={props.onMove}
          />
        </span>
        <Button
          size="small"
          variant="quiet"
          aria-label={`Remove field ${n}`}
          disabled={props.count <= props.minRows}
          onClick={props.onRemove}
        >
          Remove field
        </Button>
      </div>
    </div>
  );
}

/** A change the host may act on besides the rows: a field renamed, so the steps that read it follow. */
export interface FieldsChange {
  renamed?: { from: string; to: string };
}

/**
 * The fields of a start, one row each (board 9, left): a drag handle, the label with a dot when it
 * is required, `trigger · name`, and the kind of answer. A row opens its editor beside it, or as a
 * sheet on a phone; Esc closes it back to its row. Rows are moved by dragging, by Alt+↑/↓ on a row,
 * and by the editor's move buttons. A field added opens on its label; one removed passes the focus
 * to the row that took its place, then the one before it, then + Field.
 */
export function FieldBuilder({
  rows,
  kinds,
  limits,
  problems,
  heading,
  max = 100,
  minRows = 0,
  onChange,
  fresh,
  cleanName = (name) => name,
  disabled,
  empty,
  readAs = (name) => `trigger · ${name}`,
  renames = false,
  tables,
  aside,
  note,
}: {
  rows: BuilderRow[];
  kinds: Kind[];
  /** Whether the shortest/longest (smallest/largest) are offered. */
  limits: boolean;
  /** What is wrong with a row, by its place. */
  problems: Map<number, string>;
  /** Names the list for a screen reader: the section around it says it on the page. */
  heading: string;
  max?: number;
  /** The fewest rows: the last ones cannot be removed. */
  minRows?: number;
  onChange: (rows: BuilderRow[], change?: FieldsChange) => void;
  /** A row to add. */
  fresh: (rows: BuilderRow[]) => BuilderRow;
  cleanName?: (name: string) => string;
  disabled?: boolean;
  empty?: string;
  /** How later steps read a field. */
  readAs?: (name: string) => string;
  /** Renaming a field rewrites the steps that read it (the host does it, on `renamed`). */
  renames?: boolean;
  /** The workspace's tables, for Row of; undefined while they are read. */
  tables?: Option[] | undefined;
  /** Beside + Field: the way to the JSON Schema. */
  aside?: ReactNode;
  /** One quiet line under the list. */
  note?: string;
}) {
  const group = useRef<HTMLFieldSetElement>(null);
  const keys = useKeys(rows.length);
  const wide = useWide(640);
  const [editing, setEditing] = useState<string>();
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  const after = useRef<number | undefined>(undefined);
  const justAdded = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after each add, removal or move
  useEffect(() => {
    if (justAdded.current) {
      justAdded.current = false;
      const last = keys.keys[keys.keys.length - 1];
      if (last) {
        setAdded((before) => new Set(before).add(last));
        setEditing(last);
      }
      return;
    }
    const at = after.current;
    if (at === undefined) return;
    after.current = undefined;
    // The row that took the removed one's place, else the one before it, else + Field.
    const shut = group.current?.querySelectorAll<HTMLElement>("[data-field-row]");
    const target = shut?.[Math.min(at, (shut?.length ?? 0) - 1)];
    (target ?? group.current?.querySelector<HTMLElement>("[data-add-field]"))?.focus();
  }, [rows]);
  const change = (at: number, patch: Partial<BuilderRow>) =>
    onChange(rows.map((row, index) => (index === at ? { ...row, ...patch } : row)));
  const move = (from: number, to: number) => {
    if (to < 0 || to >= rows.length || from === to) return;
    keys.move(from, to);
    onChange(moveRow(rows, from, to));
  };
  // Dragged by its handle, or Alt+↑/↓ on the row: the shared sortable, as every list with a handle.
  const sort = useSortable({
    ids: keys.keys,
    nameOf: (key) => {
      const row = rows[keys.keys.indexOf(key)];
      return row?.label || row?.name || "the field";
    },
    onReorder: (ids, moved) => move(keys.keys.indexOf(moved), ids.indexOf(moved)),
    // Moved by Alt+↑/↓ on its row, the row keeps the focus.
    focus: "[data-main]",
  });
  // The latest rows, for a removal that waits for its editor to leave.
  const latest = useRef({ rows, onChange });
  latest.current = { rows, onChange };
  const remove = (at: number) => {
    const key = keys.keys[at];
    // The editor closes with its motion first; then the row goes.
    setEditing(undefined);
    setTimeout(() => {
      const now = key === undefined ? -1 : keys.keys.indexOf(key);
      if (now < 0) return;
      after.current = now;
      keys.remove(now);
      latest.current.onChange(latest.current.rows.filter((_, index) => index !== now));
    }, CLOSING_MS);
  };
  const editingAt = editing === undefined ? -1 : keys.keys.indexOf(editing);
  // The sheet keeps the field it showed while it leaves.
  const sheetAt = useLast(editingAt >= 0 ? editingAt : undefined);
  const editor = (at: number) => {
    const row = rows[at] as BuilderRow;
    const key = keys.keys[at] as string;
    return (
      <FieldEditor
        key={key}
        row={row}
        n={at + 1}
        count={rows.length}
        kinds={kinds}
        limits={limits}
        problem={row.name.trim() === "" && added.has(key) ? undefined : problems.get(at)}
        readAs={readAs}
        renames={renames}
        tables={tables}
        minRows={minRows}
        added={added.has(key)}
        cleanName={cleanName}
        onChange={(patch) => change(at, patch)}
        onRename={(to) =>
          onChange(
            rows.map((one, index) => (index === at ? { ...one, name: to } : one)),
            row.name ? { renamed: { from: row.name, to } } : undefined,
          )
        }
        onMove={(by) => move(at, at + by)}
        onRemove={() => remove(at)}
      />
    );
  };
  const titleOf = (row: BuilderRow) => `Field · ${row.label || row.name || "New field"}`;
  // Esc closes the editor back to its row, and goes no further (not out of the step).
  const closeOnEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    setEditing(undefined);
  };
  return (
    <fieldset
      ref={group}
      className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0"
      disabled={disabled === true}
    >
      <legend className="sr-only">{heading}</legend>
      <div className="flex min-w-0 flex-col overflow-hidden rounded-panel border border-line">
        {rows.length === 0 ? (
          <p className="m-0 px-3 py-3 text-body-sm text-ink-muted">{empty ?? "No fields yet."}</p>
        ) : (
          <ul
            ref={sort.list}
            className="m-0 flex min-w-0 list-none flex-col divide-y divide-line p-0"
          >
            {rows.map((row, at) => {
              const key = keys.keys[at] as string;
              const problem =
                row.name.trim() === "" && added.has(key) && editing === key
                  ? undefined
                  : problems.get(at);
              const about = aboutRow(row);
              const open = editing === key;
              const label = row.label || row.name || "New field";
              const button = (
                <button /* button-look: a row of a list of fields */
                  type="button"
                  data-field-row=""
                  data-main=""
                  aria-haspopup="dialog"
                  aria-expanded={open}
                  aria-label={`${label}${row.required ? ", required" : ""}, ${KIND_TAG[row.kind]}${problem ? `, ${problem}` : ""}`}
                  aria-description="Opens its editor. Alt+Up or Alt+Down moves it."
                  className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 border-0 bg-transparent py-2 pr-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  {...(wide ? {} : { onClick: () => setEditing(open ? undefined : key) })}
                  onKeyDown={(event) => sort.rowKeyDown(event, key)}
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="min-w-0 break-words text-body-sm text-ink">{label}</span>
                      {row.required ? (
                        <span
                          aria-hidden="true"
                          title="Required"
                          className="size-1.5 shrink-0 rounded-full bg-attention"
                        />
                      ) : null}
                    </span>
                    {row.name ? (
                      <span
                        data-read-as=""
                        className="min-w-0 break-all font-mono text-meta text-ink-muted"
                      >
                        {readAs(row.name)}
                      </span>
                    ) : null}
                    {about ? (
                      <span className="min-w-0 break-words text-meta text-ink-muted">{about}</span>
                    ) : null}
                    {problem ? (
                      <span className="min-w-0 break-words text-meta text-danger">{problem}</span>
                    ) : null}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 self-center">
                    <span className="rounded-inner border border-line px-1 font-mono text-meta text-ink-muted">
                      {KIND_TAG[row.kind]}
                    </span>
                    <ChevronRight aria-hidden="true" size={14} className="text-ink-muted" />
                  </span>
                </button>
              );
              return (
                <li
                  key={key}
                  data-field-key={key}
                  {...sort.row(key)}
                  className={`flex min-w-0 items-stretch border-l-2 hover:bg-hover ${
                    open ? "border-l-action-ink bg-selected" : "border-l-transparent"
                  } ${LIFTED}`}
                >
                  <button
                    type="button"
                    {...sort.handle(key)}
                    aria-label={`Reorder ${label}. Alt and the up or down arrow move it.`}
                    className="flex w-7 shrink-0 cursor-grab items-start justify-center bg-transparent pt-3 text-ink-subtle hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  >
                    <GripVertical aria-hidden="true" size={14} />
                  </button>
                  {wide ? (
                    <Popover
                      trigger={button}
                      title={titleOf(row)}
                      titleHidden
                      side="left"
                      align="start"
                      // Beside the whole list, so the row stays in sight.
                      anchor={sort.list}
                      open={open}
                      onOpenChange={(next) => setEditing(next ? key : undefined)}
                    >
                      {/* biome-ignore lint/a11y/noStaticElementInteractions: Esc in the editor closes it to its row */}
                      <div
                        className="flex w-[21rem] max-w-full flex-col gap-3 text-ink"
                        onKeyDown={closeOnEscape}
                      >
                        <div className="flex items-center justify-between gap-2 border-line border-b pb-2">
                          <p className="m-0 min-w-0 break-words text-body-sm font-semibold">
                            {titleOf(row)}
                          </p>
                          <button
                            type="button"
                            aria-label="Close the field's editor"
                            onClick={() => setEditing(undefined)}
                            className="border border-line-control inline-flex size-8 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ring"
                          >
                            <X size={16} aria-hidden />
                          </button>
                        </div>
                        {editor(at)}
                      </div>
                    </Popover>
                  ) : (
                    button
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-line border-t px-2 py-2">
          <Button
            size="small"
            data-add-field=""
            disabled={rows.length >= max}
            onClick={() => {
              justAdded.current = true;
              onChange([...rows, fresh(rows)]);
            }}
          >
            <Plus aria-hidden="true" size={14} /> Field
          </Button>
          {aside}
        </div>
      </div>
      {note ? <p className="m-0 text-meta text-ink-muted">{note}</p> : null}
      <span role="status" className="sr-only">
        {sort.said}
      </span>
      {wide ? null : (
        <Dialog
          open={sheetAt !== undefined && editingAt >= 0}
          size="sheet"
          title={titleOf(rows[sheetAt ?? 0] ?? NEW_BUILDER_ROW)}
          onClose={() => setEditing(undefined)}
        >
          {/* biome-ignore lint/a11y/noStaticElementInteractions: Esc in the editor closes it to its row */}
          <div onKeyDown={closeOnEscape}>
            {sheetAt !== undefined && rows[sheetAt] ? editor(sheetAt) : null}
          </div>
        </Dialog>
      )}
    </fieldset>
  );
}
