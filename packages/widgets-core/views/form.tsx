import {
  Button,
  CheckboxField,
  ComboboxField,
  checkValue,
  DateField,
  EmptyState,
  FieldMarks,
  halfTypedIn,
  type JsonSchema,
  MoneyField,
  MultiSelectField,
  Notice,
  NumberField,
  type Option,
  SelectField,
  stopAtHalfTyped,
  TextAreaField,
  TextField,
  useToastIfAny,
  withItsBreaks,
} from "@volvel/ui";
import type { ColumnInfo, RecordData, WidgetViewProps } from "@volvel/widgets";
import { moneyFormatOf, moneyText, mustGive } from "@volvel/widgets";
import {
  exactJson,
  heldProblem,
  longNumberProblem,
  readJson,
  roundedOf,
} from "@volvel/widgets/internal/json";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { defaultColumns } from "./cells.tsx";
import { offeredFor } from "./format.ts";

/** One field of the form, as `config.fields` lists it. */
interface FieldConfig {
  column: string;
  label?: string;
  help?: string;
  section?: string;
  required?: boolean;
  /** How the value is typed in: money kept in cents is typed as dollars. */
  format?: { style?: string; minorUnits?: boolean; currency?: string };
  /** What the field starts with in a new record: today, the person filling it in, or a fixed value. */
  initial?: { kind: "today" | "me" | "value"; as?: "email" | "name" | "id"; value?: unknown };
}

export interface FormConfig {
  mode: "create" | "edit";
  fields: readonly FieldConfig[];
  submitLabel?: string;
}

/**
 * What a column may say beyond `ColumnInfo` today: the table it points to and
 * whether it must be given (the data server's), and how its number is shown.
 */
type FormColumn = ColumnInfo & {
  references?: string;
  required?: boolean;
  /** A number's format, as the table's widgets give it. `currency` is money. */
  format?: { style?: string; minorUnits?: boolean; currency?: string };
  /** The column holds a list of values. */
  multiple?: boolean;
  maxLength?: number;
};

/**
 * `onClose` is the one thing a form needs that the view props lack: a way to close the
 * modal or sheet it is in. When the host gives it, the form draws Cancel.
 */
export type FormViewProps = WidgetViewProps<FormConfig>;

type Values = Record<string, unknown>;

const words = (name: string) => {
  const text = name.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

type Kind =
  | "text"
  | "longtext"
  | "integer"
  | "number"
  | "money"
  | "date"
  | "timestamp"
  | "boolean"
  | "enum"
  | "reference"
  | "file"
  | "json";

/** A column that holds a list of values: marked so, or a several-choice column. */
const holdsList = (column: FormColumn) =>
  column.multiple === true || column.type.toLowerCase() === "enum_list";

function kindOf(column: FormColumn): Kind {
  const type = column.type.toLowerCase();
  if (type === "reference") return "reference";
  if (type === "file") return "file";
  if (type === "enum" || type === "enum_list") return "enum";
  if (type === "boolean") return "boolean";
  if (type === "date") return "date";
  if (type === "timestamp") return "timestamp";
  if (type === "json") return "json";
  if (type === "money" || (column.format ?? moneyFormatOf(column))?.style === "currency") {
    return "money";
  }
  if (type === "integer") return "integer";
  if (type === "number") return "number";
  if (typeof column.maxLength === "number" && column.maxLength > 1000) return "longtext";
  if (column.format && (column.format as { style?: string }).style === "textarea")
    return "longtext";
  return "text";
}

/**
 * The money a field is typed in: its own format, else what the table says the column holds. It is
 * kept as minor units (cents) when that says so, and typed as dollars; a column of type `money`
 * is cents.
 */
export function moneyOf(column: FormColumn): { currency: string; minorUnits: boolean } {
  const known = column.format?.style === "currency" ? column.format : moneyFormatOf(column);
  return {
    currency: known?.currency ?? "USD",
    minorUnits: known?.minorUnits ?? column.type.toLowerCase() === "money",
  };
}

/** The schema of one column, so the checks are the kit's own (`checkValue`). `held` is what the record has. */
function schemaOf(column: FormColumn, kind: Kind, held: unknown): JsonSchema {
  let one: JsonSchema;
  switch (kind) {
    case "integer":
      one = { type: "integer" };
      break;
    case "money":
      // Kept in whole units, a column of numbers takes a part of one: 12.50 dollars.
      one = { type: column.type.toLowerCase() === "number" ? "number" : "integer" };
      break;
    case "number":
      one = { type: "number" };
      break;
    case "boolean":
      one = { type: "boolean" };
      break;
    case "date":
      one = { type: "string", format: "date" };
      break;
    case "timestamp":
      one = { type: "string", format: "date-time" };
      break;
    case "enum":
      // A list keeps a value it held and no longer offers, beside the ones added to it.
      one = { enum: offeredFor(column, held).map((value) => value.value) };
      break;
    case "json":
    case "file":
      return {};
    default:
      one = { type: "string" };
  }
  return holdsList(column) ? { type: "array", items: one } : one;
}

const isEmpty = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

const same = (a: unknown, b: unknown) =>
  (isEmpty(a) && isEmpty(b)) || JSON.stringify(a) === JSON.stringify(b);

/**
 * A json column is typed as text and sent as the value it spells. Text it holds is written with
 * its quotes: without them "12" would read back as a number, and "hello" as no JSON at all.
 */
const jsonText = (value: unknown) =>
  value === undefined || value === null ? "" : exactJson(value, 2);

/** A moment as the reader's clock writes it, `2026-03-09T14:30`: what a time field is given. */
export function localTime(instant: string): string {
  const at = new Date(instant);
  if (Number.isNaN(at.getTime())) return instant;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** What the reader typed on their clock, as the moment it is: ISO 8601 in UTC, which the rows take. */
export function instantOf(typed: string): string {
  const at = new Date(typed);
  return Number.isNaN(at.getTime()) ? typed : at.toISOString();
}

/** JSON as one text for each value: the order of an object's keys says nothing. */
const spelt = (value: unknown) =>
  JSON.stringify(value ?? null, (_key, one: unknown) =>
    one !== null && typeof one === "object" && !Array.isArray(one)
      ? Object.fromEntries(Object.entries(one).sort(([a], [b]) => (a < b ? -1 : 1)))
      : one,
  );

/** The numbers a double cannot hold in a value, as the database has them: two can be read as one. */
const longNumbers = (value: unknown) =>
  roundedOf(value)
    .map((one) => `${one.path}=${one.number}`)
    .sort()
    .join();

/**
 * Whether two values of a column are one to the person at its field. What the field makes of a
 * value is not always written as the record writes it: a time without its seconds, text without
 * its carriage returns, JSON in another layout. Neither is a change.
 */
function agree(kind: Kind, a: unknown, b: unknown): boolean {
  if (kind === "json") return spelt(a) === spelt(b) && longNumbers(a) === longNumbers(b);
  if (same(a, b)) return true;
  if (typeof a !== "string" || typeof b !== "string") return false;
  // The moment, not the clock: the hour that comes twice when clocks go back is two hours.
  if (kind === "timestamp") {
    const minute = (text: string) => Math.floor(new Date(text).getTime() / 60_000);
    return minute(a) === minute(b);
  }
  if (kind === "date") return a.slice(0, 10) === b.slice(0, 10);
  const lines = (text: string) => text.replace(/\r\n?/g, "\n");
  return lines(a) === lines(b);
}

/** Today as the page reads it: the day on the clock of the browser, as its date filters do. */
export function today(now = new Date()): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/**
 * What a field of a new record starts with, by what its `initial` says: today (a date, or
 * the moment for a timestamp), the person filling it in, or a fixed value. Nothing when it
 * says none, or the host doesn't know who is looking.
 */
export function initialValue(
  field: FieldConfig,
  kind: Kind,
  viewer: FormViewProps["viewer"],
  now = new Date(),
): unknown {
  const initial = field.initial;
  if (!initial) return undefined;
  if (initial.kind === "value") return initial.value;
  if (initial.kind === "today") {
    if (kind === "date") return today(now);
    if (kind === "timestamp") return now.toISOString();
    return undefined;
  }
  if (!viewer) return undefined;
  return viewer[initial.as ?? "email"];
}

/**
 * What the form starts with: the open record's values for the fields. A new record starts
 * with each field's own start (`initial`), else what the table gives a row that gives none
 * (the column's default); an open record's own value always wins.
 */
function startValues(
  fields: readonly FieldConfig[],
  record: Values | null,
  kinds: (field: FieldConfig) => Kind,
  viewer: FormViewProps["viewer"],
  defaults?: ReadonlyMap<string, unknown>,
): Values {
  const out: Values = {};
  for (const field of fields) {
    if (!record) {
      const value = initialValue(field, kinds(field), viewer) ?? defaults?.get(field.column);
      if (!isEmpty(value)) out[field.column] = value;
      continue;
    }
    const held = record[field.column];
    if (held !== undefined && held !== null) out[field.column] = held;
  }
  return out;
}

/** The server's `/inputs/total` or `total`, as a column name. */
const columnOf = (path: string) => path.replace(/^\/?inputs\//, "").replace(/^\//, "");

/** A json column's text, read: nothing when empty, not ok when it is not JSON. */
function jsonIn(text: string): { ok: boolean; value?: unknown } {
  if (text.trim() === "") return { ok: true };
  try {
    return { ok: true, value: readJson(text) };
  } catch {
    return { ok: false };
  }
}

const PAUSE = 200;

/**
 * Create or edit a record. Its fields come from the table's columns, each drawn
 * with the kit's control for its type, checked here with the kit's `checkValue`
 * and again by the server, whose answers for a field are drawn at that field.
 * An edit sends only what was changed.
 */
export function FormView(props: FormViewProps) {
  const { config, data, building } = props;
  const input = data.record as RecordData | undefined;
  if (!input) return null;
  const edit = config.mode === "edit";
  if (edit && !input.record && !building) {
    return <EmptyState title="No record is open">Open a record to change it.</EmptyState>;
  }
  // Another record starts the fields again. The same record read again does not: what was typed
  // stays, and only what was not touched takes the new value (see `FormBody`).
  const key = `${edit ? "edit" : "create"}:${edit ? String((input.record as Values | null)?.id ?? "") : ""}`;
  return <FormBody key={key} {...props} record={input} />;
}

function FormBody({
  config,
  record: data,
  building,
  act,
  choices,
  viewer,
  close: onClose,
  unsaved,
}: FormViewProps & { record: RecordData }) {
  const edit = config.mode === "edit";
  const columns = data.columns as readonly FormColumn[];
  // A field's own format (money kept in cents, say) is how its column is typed into here.
  const byName = useMemo(
    () =>
      new Map(
        columns.map((column) => {
          const format = config.fields.find((field) => field.column === column.name)?.format;
          return [column.name, format ? { ...column, format } : column];
        }),
      ),
    [columns, config.fields],
  );
  const fields = useMemo(
    () => config.fields.filter((field) => byName.has(field.column)),
    [config.fields, byName],
  );
  const original = data.record as Values | null;
  const begin = useCallback(
    () =>
      startValues(
        fields,
        edit ? original : null,
        (field) => kindOf(byName.get(field.column) as FormColumn),
        viewer,
        new Map(columns.map((column) => [column.name, column.default])),
      ),
    [fields, original, edit, byName, viewer, columns],
  );

  const [values, setValues] = useState<Values>(begin);
  // The record as it was last read: a field still equal to it is untouched.
  const seen = useRef<Values | null>(original);
  const live = useRef(values);
  live.current = values;
  // What is typed in a json field, by column. A field that is not here holds what the record does.
  // A JSON field that the page starts as text starts as that text, as if typed: `{"a":1}` is an
  // object. A default of the table is a value already: its text is text.
  const beginTyped = () => {
    const out: Record<string, string> = {};
    if (edit) return out;
    for (const { column: name, initial } of fields) {
      const json = kindOf(byName.get(name) as FormColumn) === "json";
      if (json && initial?.kind === "value" && typeof initial.value === "string") {
        out[name] = initial.value;
      }
    }
    return out;
  };
  const [typed, setTyped] = useState<Record<string, string>>(beginTyped);
  const liveTyped = useRef(typed);
  liveTyped.current = typed;
  const [errors, setErrors] = useState<Record<string, string>>({});
  // What is typed in a money field and is not an amount: it blocks sending, in words.
  const [problems, setProblems] = useState<Record<string, string>>({});
  const liveProblems = useRef(problems);
  liveProblems.current = problems;
  // What this form saved and has not yet read back, by column: its own save is not someone else's.
  const saved = useRef<Values>({});
  // What is being sent. What is read back before the answer comes is not `saved`: it is the record.
  const sending = useRef<Values>({});
  /** What a field is compared with: this form's last save of it, or else the record as last read. */
  const baseOf = (name: string, record: Values | null) =>
    Object.hasOwn(saved.current, name) ? saved.current[name] : record?.[name];
  // Each refusal is one of its own, also when it has the words of the one before.
  const [failure, setFailure] = useState<{ why: string }>();
  const [note, setNote] = useState<string>();
  const [pending, setPending] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const off = building || pending;
  // A form is sent by its own button, so another record chosen under it does not send it: the host
  // says what was typed and not saved. One that was being sent goes on, and says if it fails.
  const toast = useToastIfAny();
  const here = useRef(true);
  // Why the save was refused, until the form has drawn it.
  const undrawn = useRef<string>(undefined);
  const sayGone = (words: string) => toast?.danger(words);
  const goes = useRef(sayGone);
  goes.current = sayGone;
  // As the form goes from the page, not after. A refusal that came at once with the next record was
  // never drawn: it is said here.
  useLayoutEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      if (undrawn.current !== undefined) goes.current(undrawn.current);
      undrawn.current = undefined;
    };
  }, []);
  useLayoutEffect(() => {
    if (failure !== undefined) undrawn.current = undefined;
  }, [failure]);
  const [name] = defaultColumns(columns);
  const named = name ? original?.[name.name] : undefined;
  const about =
    typeof named === "string" || typeof named === "number" ? String(named) : "the record before";
  // A field keeps half a value to itself: the form looks once the field has read what was typed.
  const [half, setHalf] = useState(false);
  const look = () => queueMicrotask(() => setHalf(halfTypedIn(form.current) !== undefined));
  // What was sent and taken is saved, though the record is not read again yet: `baseOf` has it.
  const dirty =
    edit &&
    !pending &&
    (half ||
      fields.some(({ column }) => {
        const kind = kindOf(byName.get(column) as FormColumn);
        const base = baseOf(column, original);
        const text = typed[column];
        // Text put back as it was is no change, also when it is no JSON to read.
        const read =
          text === undefined || text === jsonText(base)
            ? { ok: true, value: text === undefined ? values[column] : base }
            : jsonIn(text);
        return problems[column] !== undefined || !read.ok || !agree(kind, read.value, base);
      }));
  useEffect(() => {
    unsaved?.(dirty ? `What you typed for ${about} was not saved.` : undefined);
  }, [unsaved, dirty, about]);

  // The record read again with another value for a column: a field nobody touched takes it, and
  // one that was touched keeps what was typed, said so.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new read of the record matters here
  useEffect(() => {
    const before = seen.current;
    seen.current = original;
    if (!edit || !before || !original) return;
    const kindIn = (name: string) => kindOf(byName.get(name) as FormColumn);
    for (const [name, value] of Object.entries(sending.current)) {
      if (byName.has(name) && agree(kindIn(name), value, original[name])) {
        delete sending.current[name];
      }
    }
    // A field that was saved is looked at even when the record reads as it did before the save:
    // someone put the old value back.
    const changed = fields.filter(
      ({ column }) =>
        Object.hasOwn(saved.current, column) ||
        !agree(kindIn(column), before[column], original[column]),
    );
    if (changed.length === 0) return;
    const now = live.current;
    const next = { ...now };
    const kept = new Set<string>();
    const others: string[] = [];
    // Saved, and the record reads as it did before that save: its action does not write the
    // column, or the old value was put back. Nobody can say which, so nobody is named.
    const notTaken: string[] = [];
    for (const field of changed) {
      const name = field.column;
      const kind = kindIn(name);
      // JSON being typed is not in the values. Text that is not a value yet is like no value.
      const text = liveTyped.current[name];
      const read = text === undefined ? { ok: true, value: now[name] } : jsonIn(text);
      const holds = (value: unknown) =>
        read.ok && !liveProblems.current[name] && agree(kind, read.value, value);
      const base = baseOf(name, before);
      const ownSave = agree(kind, base, original[name]);
      delete saved.current[name];
      if (!holds(base) && !holds(original[name])) {
        kept.add(name);
        const label = field.label?.trim() || byName.get(name)?.label || words(name);
        if (!ownSave) (agree(kind, before[name], original[name]) ? notTaken : others).push(label);
        continue;
      }
      const none = kind === "json" ? (original[name] ?? null) === null : isEmpty(original[name]);
      if (none) delete next[name];
      else next[name] = original[name];
    }
    setValues(next);
    setTyped((held) => {
      const rest = { ...held };
      for (const field of changed) if (!kept.has(field.column)) delete rest[field.column];
      return rest;
    });
    const says = [
      ...(others.length > 0
        ? [`${others.join(", ")} ${others.length === 1 ? "was" : "were"} changed by someone else.`]
        : []),
      ...(notTaken.length > 0
        ? [
            `${notTaken.join(", ")} ${notTaken.length === 1 ? "does" : "do"} not hold what you saved.`,
          ]
        : []),
    ];
    if (says.length > 0) setNote(`${says.join(" ")} What you typed is kept.`);
  }, [original]);

  // A one-line box drops the line breaks of a text without a word. A text that has some is changed in
  // a box of several lines, which stays when the person takes the last one out.
  const lined = useRef(new Set<string>());
  const info = (field: FieldConfig) => {
    const column = byName.get(field.column) as FormColumn;
    const own = kindOf(column);
    const hasLines = (value: unknown) => typeof value === "string" && /[\r\n]/.test(value);
    if (own === "text" && (hasLines(values[column.name]) || hasLines(original?.[column.name]))) {
      lined.current.add(column.name);
    }
    const kind = own === "text" && lined.current.has(column.name) ? "longtext" : own;
    return {
      column,
      kind,
      // The server's own rule: asked for when the column is required and has no default.
      required: field.required ?? (edit ? column.required === true : mustGive(column)),
      label: field.label?.trim() || column.label || words(column.name),
    };
  };

  const set = (name: string, value: unknown) => {
    setValues((now) => {
      const next = { ...now };
      if (isEmpty(value)) delete next[name];
      else next[name] = value;
      return next;
    });
    setErrors((now) => {
      if (!(name in now)) return now;
      const { [name]: _gone, ...rest } = now;
      return rest;
    });
    setFailure(undefined);
    setNote(undefined);
  };

  /** Problems with the values, before anything is sent, by column. */
  const check = (): Record<string, string> => {
    const found: Record<string, string> = {};
    const properties: Record<string, JsonSchema> = {};
    const subject: Values = {};
    for (const field of fields) {
      const { column, kind, required } = info(field);
      const value = values[column.name];
      if (kind === "json") {
        const text = typed[column.name] ?? jsonText(value);
        // What the record holds and nobody changed is not sent, so it may hold any number.
        const held = edit ? original?.[column.name] : undefined;
        const untouched = edit && text === jsonText(held);
        const { ok } = jsonIn(text);
        const long = untouched
          ? undefined
          : ok
            ? longNumberProblem(text, held)
            : (heldProblem(held) ?? "This is not valid JSON.");
        if (long) found[column.name] = long;
        else if (required && text.trim() === "") found[column.name] = "This is required.";
        continue;
      }
      const typedWrong = problems[column.name];
      if (typedWrong) {
        found[column.name] = typedWrong;
        continue;
      }
      if (required && isEmpty(value)) {
        found[column.name] = "This is required.";
        continue;
      }
      // What the record held already is not this person's to correct, and is not sent.
      const held = edit ? baseOf(column.name, original) : undefined;
      if (edit && agree(kind, held, value)) continue;
      properties[column.name] = schemaOf(column, kind, held);
      if (!isEmpty(value)) subject[column.name] = value;
    }
    const checked = checkValue({ type: "object", properties }, subject);
    for (const [pointer, message] of Object.entries(checked)) {
      const name = pointer.replace(/^\//, "").split("/")[0] ?? "";
      if (name && !found[name]) found[name] = message;
    }
    return found;
  };

  const notSaved = `What you typed for ${about} was not saved.`;
  /** Says why the save was refused: on the form, or in a message (`gone`) when the form has left. */
  const refuse = (why: string, gone = `${notSaved} ${why}`) => {
    if (!here.current) {
      sayGone(gone);
      return;
    }
    undrawn.current = gone;
    setFailure({ why });
  };
  /** What was sent for a field, for a message, when it is short enough to say. */
  const wrote = (name: string, sent: unknown) => {
    const column = byName.get(name) as FormColumn;
    const kind = kindOf(column);
    const words =
      kind === "money" && typeof sent === "number"
        ? moneyText(sent, moneyOf(column))
        : kind === "enum"
          ? (offeredFor(column, undefined).find((one) => one.value === sent)?.label ?? "")
          : typeof sent === "number" || kind === "text" || kind === "longtext" || kind === "date"
            ? String(sent ?? "")
            : "";
    return words === "" || words.length > 40 || /[\r\n]/.test(words)
      ? ""
      : ` You typed "${words}".`;
  };
  /** The message for a form that has left the page: which fields were wrong, and why. */
  const goneWords = (wrong: Record<string, string>, sent: Values) => {
    const named = fields.filter(({ column }) => wrong[column] !== undefined);
    const said = named.slice(0, 3).map((field) => {
      const name = field.column;
      return { label: info(field).label, rest: `${wrong[name]}${wrote(name, sent[name])}` };
    });
    const [first] = said;
    if (!first) return undefined;
    // Nothing else was sent: it is said as record details says it.
    if (Object.keys(sent).length === 1) {
      return `${first.label} of ${about} was not saved. ${first.rest}`;
    }
    const more = named.length - said.length;
    return [
      notSaved,
      ...said.map(({ label, rest }) => `${label}: ${rest}`),
      ...(more > 0 ? [`${more} more ${more === 1 ? "field was" : "fields were"} refused.`] : []),
    ].join(" ");
  };
  const submit = async (event: { preventDefault(): void }) => {
    event.preventDefault();
    if (off || !act) return;
    setFailure(undefined);
    setNote(undefined);
    if (stopAtHalfTyped(form.current)) return;
    const found = check();
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first !== undefined) {
      const control = form.current?.querySelector(`[name="${CSS.escape(first)}"]`);
      if (control instanceof HTMLElement) control.focus();
      return;
    }

    const inputs: Values = {};
    for (const field of fields) {
      const { column, kind } = info(field);
      const value: unknown = values[column.name];
      const text = kind === "json" ? typed[column.name] : undefined;
      if (text !== undefined) {
        // The text of a value that is not shown exactly is no JSON, and is not a change.
        if (edit && text === jsonText(original?.[column.name])) continue;
        // JSON says itself what is empty: an empty list or text is a value, and only no text is none.
        const spelled = jsonIn(text).value ?? null;
        if (edit ? !agree(kind, spelled, baseOf(column.name, original)) : spelled !== null) {
          inputs[column.name] = spelled;
        }
        continue;
      }
      if (edit) {
        const base = baseOf(column.name, original);
        if (agree(kind, base, value)) continue;
        const own = typeof value === "string" ? withItsBreaks(value, base) : value;
        inputs[column.name] = isEmpty(value) ? null : own;
      } else if (!isEmpty(value)) {
        inputs[column.name] = value;
      }
    }
    if (edit && Object.keys(inputs).length === 0) {
      setNote("Nothing has changed yet.");
      return;
    }

    const id = original?.id;
    setPending(true);
    sending.current = { ...inputs };
    let outcome: Awaited<ReturnType<typeof act>>;
    try {
      outcome = await act("config/submit", {
        ...(edit && id !== undefined ? { record: String(id) } : {}),
        inputs,
      });
    } catch (caught) {
      setPending(false);
      const message = caught instanceof Error ? caught.message : "It could not be sent. Try again.";
      refuse(message);
      return;
    }
    setPending(false);
    if (outcome.ok) {
      if (edit) {
        saved.current = { ...saved.current, ...sending.current };
      } else {
        setValues(begin());
        setTyped(beginTyped());
        setProblems({});
        setErrors({});
      }
      return;
    }
    if ("cancelled" in outcome) return;
    const fromServer: Record<string, string> = {};
    for (const [path, message] of Object.entries(outcome.fields ?? {})) {
      fromServer[columnOf(path)] = message;
    }
    refuse(outcome.message, goneWords(fromServer, inputs));
    if (here.current) setErrors(fromServer);
  };

  const sections: { title: string | undefined; fields: FieldConfig[] }[] = [];
  for (const field of fields) {
    const last = sections[sections.length - 1];
    const title = field.section?.trim() || undefined;
    if (last && last.title === title) last.fields.push(field);
    else sections.push({ title, fields: [field] });
  }

  if (fields.length === 0) {
    return building ? (
      <p className="m-0 text-ink-muted">Choose the fields in the Display tab.</p>
    ) : null;
  }

  const draw = (field: FieldConfig) => {
    const { column, kind, required, label } = info(field);
    const name = column.name;
    const common = {
      name,
      label,
      required,
      disabled: off,
      // A field shown in another unit than it is kept in (dollars, kept as cents) doesn't
      // borrow the column's description, which speaks of how it is kept.
      ...(field.help
        ? { hint: field.help }
        : column.description && !field.format
          ? { hint: column.description }
          : {}),
      error: errors[name],
    };
    const held = values[name];

    if (kind === "reference") {
      return (
        <ReferenceField
          key={name}
          column={column}
          label={label}
          hint={common.hint}
          error={errors[name]}
          required={required}
          disabled={off}
          value={held}
          choices={building ? undefined : choices}
          onChange={(next) => set(name, next)}
        />
      );
    }
    if (holdsList(column) && kind === "enum") {
      const had = edit ? original?.[name] : undefined;
      const options: Option[] = offeredFor(column, [had ?? [], held ?? []].flat());
      return (
        <MultiSelectField
          key={name}
          label={label}
          {...(common.hint ? { hint: common.hint } : {})}
          error={errors[name]}
          required={required}
          options={options}
          value={Array.isArray(held) ? (held as string[]) : []}
          disabled={off}
          onChange={(next) => set(name, next)}
        />
      );
    }
    switch (kind) {
      case "file":
        // A form cannot take a file to a row yet: said at the field, never a box to type an id in.
        return (
          <div key={name} data-form-file={name} className="flex min-w-0 flex-col gap-1">
            <span className="text-label font-medium text-ink">{label}</span>
            <p className="m-0 text-body-sm text-ink-muted">
              A file cannot be added in a form. Add it to the row in the table.
            </p>
          </div>
        );
      case "boolean":
        return (
          <CheckboxField
            key={name}
            {...common}
            checked={held === true}
            onChange={(checked) => set(name, checked)}
          />
        );
      case "enum": {
        const options = [
          { value: "", label: required ? "Select one" : "None" },
          // What the record held stays on offer, so that a change can be put back.
          ...offeredFor(column, edit ? original?.[name] : held),
        ];
        return (
          <SelectField
            key={name}
            {...common}
            options={options}
            value={typeof held === "string" ? held : ""}
            onChange={(next) => set(name, next === "" ? undefined : next)}
          />
        );
      }
      case "integer":
      case "number":
        return (
          <NumberField
            key={name}
            {...common}
            step={kind === "integer" ? 1 : 0.01}
            value={typeof held === "number" ? held : undefined}
            onChange={(next) => set(name, next)}
          />
        );
      case "money": {
        const money = moneyOf(column);
        // The column's own words speak of how it is kept ("in cents"); this field says the currency.
        const { hint: _kept, ...rest } = common;
        return (
          <MoneyField
            key={name}
            {...rest}
            {...(field.help ? { hint: field.help } : {})}
            currency={money.currency}
            minorUnits={money.minorUnits}
            value={typeof held === "number" ? held : undefined}
            onChange={(next, problem) => {
              set(name, next);
              setProblems((now) => {
                if (problem === undefined) {
                  if (!(name in now)) return now;
                  const { [name]: _dropped, ...kept } = now;
                  return kept;
                }
                return { ...now, [name]: problem };
              });
            }}
          />
        );
      }
      case "date":
        return (
          <DateField
            key={name}
            {...common}
            value={typeof held === "string" ? held.slice(0, 10) : ""}
            onChange={(next) => set(name, next === "" ? undefined : next)}
          />
        );
      case "timestamp":
        return (
          <DateField
            key={name}
            {...common}
            withTime
            // Typed on the reader's clock and kept as the moment it is, with its zone (D21).
            value={typeof held === "string" ? localTime(held) : ""}
            onChange={(next) => set(name, next === "" ? undefined : instantOf(next))}
          />
        );
      case "longtext":
      case "json":
        return (
          <TextAreaField
            key={name}
            {...common}
            rows={kind === "json" ? 5 : 4}
            value={
              kind === "json"
                ? (typed[name] ?? jsonText(held))
                : typeof held === "string"
                  ? held
                  : ""
            }
            onChange={(next) => {
              if (kind === "json") {
                setTyped((now) => ({ ...now, [name]: next }));
                setErrors((now) => {
                  const { [name]: _gone, ...rest } = now;
                  return rest;
                });
              } else set(name, next);
            }}
          />
        );
      default:
        return (
          <TextField
            key={name}
            {...common}
            value={typeof held === "string" ? held : held === undefined ? "" : String(held)}
            onChange={(next) => set(name, next)}
          />
        );
    }
  };

  return (
    <FieldMarks value="required">
      <form
        ref={form}
        noValidate
        aria-busy={pending}
        onSubmit={submit}
        onInput={look}
        onBlur={look}
        className="flex min-w-0 flex-col gap-4"
      >
        {failure ? <Notice tone="danger">{failure.why}</Notice> : null}
        {note ? <Notice tone="plain">{note}</Notice> : null}
        {sections.map((section, index) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: sections have no id; their order is their identity
            key={index}
            className="flex min-w-0 flex-col gap-4"
          >
            {section.title ? (
              <h3 className="m-0 border-line border-b pb-1 text-body-sm font-semibold text-ink">
                {section.title}
              </h3>
            ) : null}
            {/* Two across once the form has the room (a large modal, a wide page); long text takes the row. */}
            <div className="grid min-w-0 grid-cols-1 gap-x-4 gap-y-4 @[34rem]/cell:grid-cols-2">
              {section.fields.map((field) => {
                const { kind, column } = info(field);
                const whole = kind === "longtext" || kind === "json" || holdsList(column);
                return (
                  <div
                    key={field.column}
                    className={`min-w-0 ${whole ? "@[34rem]/cell:col-span-2" : ""}`}
                  >
                    {draw(field)}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
        {/* The buttons as people will see them. While building they are drawn and do nothing. */}
        <div
          // In a modal or sheet the buttons stay at the foot of what is seen, over the fields that
          // scroll under them, so that Create is always there to press.
          className={
            onClose && !building
              ? "sticky -bottom-4 z-[1] -mx-5 -mb-4 flex flex-wrap justify-end gap-2 border-line border-t bg-surface px-5 py-3"
              : "flex flex-wrap justify-end gap-2"
          }
          {...(building ? { inert: true } : {})}
        >
          {onClose ? (
            <Button disabled={pending} onClick={onClose}>
              Cancel
            </Button>
          ) : null}
          <Button
            type={building ? "button" : "submit"}
            variant="primary"
            loading={pending}
            disabled={pending || (!building && !act)}
          >
            {config.submitLabel ?? "Save"}
          </Button>
        </div>
        {building ? (
          <p className="m-0 text-body-sm text-ink-muted">
            Sends with: {fields.map((field) => info(field).label).join(", ")}
          </p>
        ) : null}
      </form>
    </FieldMarks>
  );
}

/** A chosen row the person may not read: shown in words, never by its ID. */
const HIDDEN_ROW = "A row you can't see";

/**
 * A reference: the rows it may point to, searched on the server as the person
 * types. The names of what was read are kept, so a chosen row keeps its name
 * when the list changes.
 */
function ReferenceField({
  column,
  label,
  hint,
  error,
  required,
  disabled,
  value,
  choices,
  onChange,
}: {
  column: FormColumn;
  label: string;
  hint: string | undefined;
  error: string | undefined;
  required: boolean;
  disabled: boolean;
  value: unknown;
  choices: FormViewProps["choices"] | undefined;
  onChange: (value: unknown) => void;
}) {
  const [found, setFound] = useState<Option[]>([]);
  const [failed, setFailed] = useState(false);
  // What the last answer was for, and whether it held only the first of many.
  const [read, setRead] = useState<{ typed: string; more: boolean }>();
  const known = useRef(new Map<string, string>());
  // Chosen rows asked for by ID, so each is asked once, and those the person may not read.
  const asked = useRef(new Set<string>());
  const [unseen, setUnseen] = useState<ReadonlySet<string>>(new Set());
  const [, setNamed] = useState(0);
  const latest = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const search = useCallback(
    (typed: string) => {
      if (!choices) return;
      const mine = ++latest.current;
      choices("record", column.name, typed).then(
        (list) => {
          if (mine !== latest.current) return;
          for (const one of list) known.current.set(one.value, one.label);
          setFailed(false);
          setRead({ typed: typed.trim(), more: list.more === true });
          setFound(list.map((one) => ({ value: one.value, label: one.label })));
        },
        () => {
          if (mine === latest.current) setFailed(true);
        },
      );
    },
    [choices, column.name],
  );

  useEffect(() => {
    search("");
    return () => clearTimeout(timer.current);
  }, [search]);

  const many = column.multiple === true;
  const chosen = many
    ? Array.isArray(value)
      ? (value as string[])
      : []
    : typeof value === "string" && value !== ""
      ? [value]
      : [];

  // A chosen row not among those read (past the first 50, as when editing a record) is named by
  // asking for it by ID. One the person may not read is not named, and says so in words (#300).
  const unnamed = chosen.filter((one) => !known.current.has(one) && !asked.current.has(one));
  const toName = unnamed.join(",");
  useEffect(() => {
    if (!choices || toName === "") return;
    const ids = toName.split(",");
    for (const one of ids) asked.current.add(one);
    choices("record", column.name, "", ids).then(
      (list) => {
        for (const one of list) known.current.set(one.value, one.label);
        for (const one of list.named ?? []) known.current.set(one.value, one.label);
        const hidden = ids.filter((one) => !known.current.has(one));
        if (hidden.length > 0) setUnseen((now) => new Set([...now, ...hidden]));
        setNamed((count) => count + 1);
      },
      () => {
        // Not named: the field shows what it holds, and the list says it could not be read.
        for (const one of ids) known.current.set(one, one);
        setNamed((count) => count + 1);
      },
    );
  }, [choices, column.name, toName]);
  // While its name is read, a chosen row says so rather than show its ID.
  const nameOf = (one: string) =>
    known.current.get(one) ?? (unseen.has(one) ? HIDDEN_ROW : choices ? "Reading…" : one);
  // Whatever is chosen keeps the name it was read with. The single field holds it in its list; the
  // multiple field draws it as a chip beside what the search found, so the list holds only that.
  const named: Option[] = chosen.map((one) => ({ value: one, label: nameOf(one) }));
  const options: Option[] = [...found];
  if (!many) {
    for (const one of named) {
      if (!options.some((option) => option.value === one.value)) options.push(one);
    }
  }
  const problem = failed ? "The list could not be read. Try typing again." : error;
  // What the list says: while it is read, when nothing is there or matches, and when it shows
  // only the first of many, which typing finds (the same words as the builder's value list).
  const empty = failed
    ? "The list could not be read."
    : read === undefined
      ? "Reading the rows…"
      : read.typed === ""
        ? "There is nothing to choose yet."
        : `Nothing has “${read.typed}”.`;
  const status =
    read?.more && found.length > 0
      ? read.typed === ""
        ? `Showing the first ${found.length}. Type to find others.`
        : `Showing the first ${found.length} that match. Type more to narrow them.`
      : undefined;
  const onSearch = (typed: string) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => search(typed), PAUSE);
  };
  const shared = {
    label,
    ...(hint ? { hint } : {}),
    error: problem,
    required,
    options,
    disabled,
    empty,
    placeholder: `Search ${label.toLowerCase()}`,
    status,
    onSearch,
  };
  return many ? (
    <MultiSelectField
      {...shared}
      chosen={named}
      value={chosen}
      onChange={(next) => onChange(next)}
    />
  ) : (
    <ComboboxField {...shared} value={chosen[0]} onChange={(next) => onChange(next)} />
  );
}
