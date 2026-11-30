import type { FormField } from "@volvel/manifest";
import {
  Button,
  CheckboxField,
  MoveButtons,
  NumberField,
  SelectField,
  TextField,
  useFlip,
  useKeys,
} from "@volvel/ui";
import { ChevronDown, ChevronRight, GripVertical, Plus, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { SchemaRow } from "./inputSchema.ts";

/**
 * The rows of a start's fields: one builder for both shapes a start's input is stored in, a
 * JSON Schema (a manual start) and a list of form fields (a form start). A row is the same
 * on both: label, name, type, whether it is required, a word of help, the limits of its type
 * and, for a pick, its list. `rowOfSchema`/`schemaRowOf` and `rowOfForm`/`formFieldOf` go between
 * what the builder draws and what each start saves, and neither changes how it is saved.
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
  | "id";

/** The kind as a small tag on a shut row. */
const KIND_TAG: Record<Kind, string> = {
  text: "text",
  textarea: "lines",
  email: "email",
  number: "number",
  integer: "whole",
  date: "date",
  pick: "pick",
  boolean: "yes/no",
  id: "id",
};

export const KIND_WORDS: Record<Kind, string> = {
  text: "Text",
  textarea: "Several lines",
  email: "Email",
  number: "Number",
  integer: "Whole number",
  date: "Date",
  pick: "Pick from list",
  boolean: "Yes or no",
  id: "Id",
};

/** What a manual start's input offers. `id` is a text that is a UUID: shown for a schema that has one. */
export const SCHEMA_KINDS: Kind[] = [
  "text",
  "number",
  "integer",
  "boolean",
  "date",
  "email",
  "pick",
];
/** What a form start offers: the seven its storage can hold. */
export const FORM_KINDS: Kind[] = [
  "text",
  "textarea",
  "email",
  "number",
  "date",
  "pick",
  "boolean",
];

export interface BuilderRow {
  name: string;
  label: string;
  kind: Kind;
  required: boolean;
  help: string;
  options: string[];
  min: number | undefined;
  max: number | undefined;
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

export function rowOfSchema(row: SchemaRow): BuilderRow {
  const kind: Kind =
    row.type === "string"
      ? row.options
        ? "pick"
        : (FORMAT_KIND[row.format ?? ""] ?? "text")
      : row.type === "boolean"
        ? "boolean"
        : row.type;
  return {
    name: row.name,
    label: row.title,
    kind,
    required: row.required,
    help: row.description,
    options: row.options ?? [],
    min: row.min,
    max: row.max,
    keep: { format: kind === "text" ? row.format : undefined, extras: row.extras },
  };
}

export function schemaRowOf(row: BuilderRow): SchemaRow {
  const keep = (row.keep ?? { extras: {} }) as {
    format?: string | undefined;
    extras: Record<string, unknown>;
  };
  const text = ["text", "email", "date", "pick", "id", "textarea"].includes(row.kind);
  const limits = row.kind !== "boolean" && row.kind !== "pick" && row.kind !== "date";
  return {
    name: row.name,
    type: text ? "string" : (row.kind as "number" | "integer" | "boolean"),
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
            : row.kind === "text"
              ? keep.format
              : undefined,
    options: row.kind === "pick" ? row.options : undefined,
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
    : kind === "boolean" || kind === "pick" || kind === "date"
      ? "none"
      : "length";

/** The line under a row's name when it is shut: what makes it more than its type. */
function aboutRow(row: BuilderRow): string {
  if (row.kind === "pick" && row.options.length > 0) return `Pick from: ${row.options.join(", ")}`;
  if (row.help) return row.help;
  if (row.min !== undefined && row.max !== undefined) return `${row.min} to ${row.max}`;
  return "";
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
            <button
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
        className="min-w-0 rounded-control border border-line bg-surface px-2 py-1.5 text-body-sm"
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

/**
 * The fields of a start, one row each. A row is shut to a line (label, name, type, required) and
 * opens to edit; the one just added is open. Add and Remove return the focus as they always have:
 * a field added takes it on its name, one removed passes it to the one that took its place, then
 * the one before it, then Add a field.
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
}: {
  rows: BuilderRow[];
  kinds: Kind[];
  /** Whether the shortest/longest (smallest/largest) are offered. */
  limits: boolean;
  /** What is wrong with a row, by its place. */
  problems: Map<number, string>;
  heading: string;
  max?: number;
  /** The fewest rows: the last ones cannot be removed. */
  minRows?: number;
  onChange: (rows: BuilderRow[]) => void;
  /** A row to add. */
  fresh: (rows: BuilderRow[]) => BuilderRow;
  cleanName?: (name: string) => string;
  disabled?: boolean;
  empty?: string;
}) {
  const group = useRef<HTMLFieldSetElement>(null);
  const keys = useKeys(rows.length);
  const flip = useFlip<HTMLDivElement>(keys.keys.join(" "));
  const prefix = useId();
  const after = useRef<number | undefined>(undefined);
  const added = useRef(false);
  const focusName = useRef(false);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after each add or removal
  useEffect(() => {
    if (added.current) {
      added.current = false;
      const last = keys.keys[keys.keys.length - 1];
      focusName.current = true;
      if (last) setOpen((before) => new Set(before).add(last));
      return;
    }
    const at = after.current;
    if (at === undefined) return;
    after.current = undefined;
    // The row that took the removed one's place, else the one before it, else Add a field.
    const shut = group.current?.querySelectorAll<HTMLElement>("button[aria-controls]");
    const target = shut?.[Math.min(at, (shut?.length ?? 0) - 1)];
    (target ?? group.current?.querySelector<HTMLElement>("[data-add-field]"))?.focus();
  }, [rows.length]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once the new row is open
  useEffect(() => {
    if (!focusName.current) return;
    focusName.current = false;
    const names = group.current?.querySelectorAll<HTMLElement>('input[name$="-name"]');
    names?.[names.length - 1]?.focus();
  }, [open]);
  const change = (at: number, patch: Partial<BuilderRow>) =>
    onChange(rows.map((row, index) => (index === at ? { ...row, ...patch } : row)));
  // A field just added has no name yet: that is said once its name has been left, not before.
  const said = (at: number, key: string) =>
    rows[at]?.name.trim() !== "" || left.has(key) ? problems.get(at) : undefined;
  return (
    <fieldset
      ref={group}
      className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0"
      disabled={disabled === true}
    >
      <legend className="mb-1 p-0 text-body-sm font-medium">{heading}</legend>
      {rows.length === 0 && empty ? <p className="m-0 text-meta text-ink-muted">{empty}</p> : null}
      <div ref={flip} className="flex min-w-0 flex-col gap-2">
        {rows.map((row, at) => {
          const n = at + 1;
          const key = keys.keys[at] as string;
          const problem = said(at, key);
          const shown = open.has(key) || problem !== undefined;
          const text = row.kind !== "number" && row.kind !== "integer";
          const panel = `${prefix}-${key}`;
          const about = aboutRow(row);
          return (
            <fieldset
              key={key}
              data-flip-key={key}
              className="m-0 min-w-0 rounded-control border border-line bg-surface p-0"
              onBlur={(event) => {
                if ((event.target as unknown as HTMLInputElement).name === `input-field-${n}-name`)
                  setLeft((before) => new Set(before).add(key));
              }}
            >
              <legend className="sr-only">Field {n}</legend>
              <button
                type="button"
                aria-expanded={shown}
                aria-controls={panel}
                aria-label={`${shown ? "Close" : "Edit"} field ${n}${row.name ? `, ${row.name}` : ""}`}
                className="flex w-full min-w-0 cursor-pointer items-start gap-2 border-0 bg-transparent p-2 text-left"
                onClick={() =>
                  setOpen((before) => {
                    const next = new Set(before);
                    if (next.has(key) && problem === undefined) next.delete(key);
                    else next.add(key);
                    return next;
                  })
                }
              >
                <GripVertical
                  aria-hidden="true"
                  size={14}
                  className="mt-1 shrink-0 text-ink-subtle"
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                    <span className="min-w-0 break-words text-body-sm font-medium">
                      {row.label || row.name || "New field"}
                    </span>
                    {row.label && row.name ? (
                      <span className="min-w-0 break-all font-mono text-meta text-ink-muted">
                        {row.name}
                      </span>
                    ) : null}
                  </span>
                  {about ? (
                    <span className="min-w-0 break-words text-meta text-ink-muted">{about}</span>
                  ) : null}
                </span>
                <span className="flex shrink-0 items-center gap-1.5 text-meta">
                  <span className="rounded-control border border-line px-1 font-mono text-ink-muted">
                    {KIND_TAG[row.kind]}
                  </span>
                  {row.required ? <span className="text-warning">required</span> : null}
                  {shown ? (
                    <ChevronDown aria-hidden="true" size={14} />
                  ) : (
                    <ChevronRight aria-hidden="true" size={14} />
                  )}
                </span>
              </button>
              <div
                id={panel}
                hidden={!shown}
                className="flex min-w-0 flex-col gap-2 border-t border-line p-3"
              >
                <TextField
                  name={`input-field-${n}-name`}
                  label={`Name of field ${n}`}
                  value={row.name}
                  required
                  hint={row.name ? `trigger.${row.name}` : "What the flow calls it: trigger.name"}
                  {...(problem ? { error: problem } : {})}
                  onChange={(name) => change(at, { name: cleanName(name) })}
                />
                <TextField
                  name={`input-field-${n}-title`}
                  label={`Label of field ${n}`}
                  value={row.label}
                  required={false}
                  hint="What the Start form calls it. Left empty, it shows the name."
                  onChange={(label) => change(at, { label })}
                />
                <SelectField
                  name={`input-field-${n}-type`}
                  label={`Type of field ${n}`}
                  value={row.kind}
                  options={(kinds.includes(row.kind) ? kinds : [...kinds, row.kind]).map((one) => ({
                    value: one,
                    label: KIND_WORDS[one],
                  }))}
                  onChange={(kind) =>
                    change(at, {
                      kind: kind as Kind,
                      ...(limitsOf(kind as Kind) !== limitsOf(row.kind)
                        ? { min: undefined, max: undefined }
                        : {}),
                      ...(kind === "pick" && row.options.length === 0
                        ? { options: ["One", "Two"] }
                        : {}),
                    })
                  }
                />
                {row.kind === "pick" ? (
                  <TagList
                    id={`${panel}-options`}
                    label={`Values of field ${n}`}
                    value={row.options}
                    onChange={(options) => change(at, { options })}
                  />
                ) : null}
                <CheckboxField
                  name={`input-field-${n}-required`}
                  label={`Field ${n} is required`}
                  checked={row.required}
                  onChange={(required) => change(at, { required })}
                />
                <TextField
                  name={`input-field-${n}-description`}
                  label={`About field ${n}`}
                  value={row.help}
                  required={false}
                  hint="A short description, shown beside the field on the Start form."
                  onChange={(help) => change(at, { help })}
                />
                {limits && row.kind !== "boolean" && row.kind !== "pick" && row.kind !== "date" ? (
                  <div className="grid grid-cols-2 gap-2">
                    <NumberField
                      name={`input-field-${n}-min`}
                      label={`${text ? "Shortest" : "Smallest"} of field ${n}`}
                      value={row.min}
                      required={false}
                      onChange={(min) => change(at, { min })}
                    />
                    <NumberField
                      name={`input-field-${n}-max`}
                      label={`${text ? "Longest" : "Largest"} of field ${n}`}
                      value={row.max}
                      required={false}
                      onChange={(maxValue) => change(at, { max: maxValue })}
                    />
                  </div>
                ) : null}
                <div className="flex flex-wrap items-center gap-1">
                  <MoveButtons
                    label={row.label || row.name || `field ${n}`}
                    at={at}
                    count={rows.length}
                    onMove={(by) => {
                      keys.move(at, at + by);
                      const next = [...rows];
                      const [taken] = next.splice(at, 1);
                      next.splice(at + by, 0, taken as BuilderRow);
                      onChange(next);
                    }}
                  />
                  <Button
                    size="small"
                    variant="quiet"
                    aria-label={`Remove field ${n}`}
                    disabled={rows.length <= minRows}
                    onClick={() => {
                      after.current = at;
                      keys.remove(at);
                      setLeft(new Set());
                      onChange(rows.filter((_, index) => index !== at));
                    }}
                  >
                    Remove field
                  </Button>
                </div>
              </div>
            </fieldset>
          );
        })}
      </div>
      <div>
        <Button
          size="small"
          data-add-field=""
          disabled={rows.length >= max}
          onClick={() => {
            added.current = true;
            onChange([...rows, fresh(rows)]);
          }}
        >
          <Plus aria-hidden="true" size={14} /> Add a field
        </Button>
      </div>
    </fieldset>
  );
}
