import {
  DateField,
  MultiSelectField,
  SegmentedControl,
  SelectField,
  TextField,
  useKeys,
} from "@volvel/ui";
import { ChevronDown, Plus, X } from "lucide-react";
import { type CSSProperties, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { moveActive } from "../kit/listbox.ts";
import {
  type Condition,
  chipWords,
  instantLiteral,
  instantOf,
  isComplete,
  lookup,
  numberLiteral,
  numberOf,
  type Op,
  operatorHelp,
  operatorsFor,
  type PathOption,
  pathNames,
  readCase,
  type Sentence,
  scopePaths,
  startingValue,
  textOf,
  textsLiteral,
  textsOf,
  typeTag,
  valueKind,
  writeCase,
} from "./CaseSentence.ts";
import { CelField, useAnswer } from "./CelField.tsx";
import { FlowScopeContext, useFlowScope } from "./FlowScope.tsx";
import { quoted } from "./FlowSteps.tsx";
import { chipFamily, KIND_MOTION, kindScope } from "./flow/kindFamily.ts";

/**
 * A branch case as a sentence: "When [quote · amount] [is more than] [500]", and "or" / "and" for more.
 * Every condition is built here and nowhere else (POLISH-013): the same rows can serve any other
 * field that holds a true-or-false CEL expression, such as an event start's filter. What is
 * written is the case's one CEL string, and only from conditions that are finished.
 */

const blank = (): Condition => ({ path: "", op: "is", value: "", to: "" });

/**
 * The compact controls of a sentence (POLISH-013: one place for every condition row). Each is as
 * wide as its own text, never fixed, so a condition sits on one line in a ~400 px inspector and
 * wraps whole controls, never cutting a value, in a narrower one.
 */
const compactBox =
  "h-7 min-w-0 max-w-full rounded-control border border-line-control bg-field px-2 text-xs text-ink placeholder:text-ink-muted/70 hover:border-line-strong focus-visible:outline-2 focus-visible:outline-ring";

/** The width a text needs: its length in characters, with room for padding (and a chevron). */
export function fitWidth(text: string, min: number, extra: string): CSSProperties {
  return { width: `calc(${Math.max(text.length, min)}ch + ${extra})` };
}

function CompactSelect({
  name,
  label,
  value,
  options,
  onChange,
}: {
  name: string;
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  const shown = options.find((one) => one.value === value)?.label ?? "";
  return (
    <span className="relative inline-flex min-w-0 max-w-full">
      <select
        name={name}
        aria-label={label}
        value={value}
        style={fitWidth(shown, 4, "2rem")}
        onChange={(event) => onChange(event.currentTarget.value)}
        className={`${compactBox} appearance-none pr-6`}
      >
        {options.map((one) => (
          <option key={one.value} value={one.value}>
            {one.label}
          </option>
        ))}
      </select>
      <ChevronDown
        aria-hidden="true"
        size={14}
        className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-ink-muted"
      />
    </span>
  );
}

function CompactInput({
  name,
  label,
  value,
  type = "text",
  placeholder,
  onChange,
}: {
  name: string;
  label: string;
  value: string;
  type?: "text" | "number";
  placeholder: string;
  onChange: (value: string) => void;
}) {
  return (
    <input
      name={name}
      type={type}
      aria-label={label}
      value={value}
      placeholder={placeholder}
      autoComplete="off"
      style={fitWidth(value || placeholder, type === "number" ? 4 : 6, "1.5rem")}
      onChange={(event) => onChange(event.currentTarget.value)}
      // A number has no spinner here: its arrows took the room of the digits ("10" for 100).
      className={`${compactBox} ${
        type === "number"
          ? "text-right [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          : ""
      }`}
    />
  );
}

/** A path picked from what the flow offers, or typed as `name.field`: a chip at rest, a combobox when opened. */
function PathPicker({
  name,
  label,
  value,
  options,
  onChange,
}: {
  name: string;
  label: string;
  value: string;
  options: PathOption[];
  onChange: (path: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  const [active, setActive] = useState(0);
  const steps = useContext(FlowScopeContext)?.steps;
  const typeOf = (step: string) => steps?.find((one) => one.id === step)?.kind;
  const chip = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  const listId = useId();
  const typed = text.trim();
  const shown = useMemo(() => {
    const wanted = typed.toLowerCase();
    const matches = options.filter(
      (one) => wanted === "" || one.path.toLowerCase().includes(wanted),
    );
    return matches.slice(0, 60);
  }, [options, typed]);
  // A name typed by hand is offered too, for what the scope does not list (an untyped start's field).
  const own =
    typed !== "" && pathNames(typed) && !options.some((one) => one.path === typed) ? typed : null;
  const count = shown.length + (own ? 1 : 0);

  useEffect(() => {
    if (!editing && back.current) {
      back.current = false;
      chip.current?.focus();
    }
  }, [editing]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the first match is active again as the text changes
  useEffect(() => setActive(0), [typed]);

  const close = () => {
    back.current = true;
    setEditing(false);
  };
  const pick = (path: string) => {
    if (path !== value) onChange(path);
    close();
  };
  const commit = () => {
    if (active < shown.length && shown[active] && typed !== value) return pick(shown[active].path);
    if (own && active === shown.length) return pick(own);
    close();
  };

  if (!editing) {
    const words = value ? chipWords(value) : "";
    const root = words.split(" · ")[0] ?? "";
    return (
      <button
        ref={chip}
        type="button"
        name={name}
        aria-label={`${label}: ${value ? chipWords(value) : "choose a value"}`}
        onClick={() => {
          setText(value);
          setEditing(true);
        }}
        className="flex min-h-7 w-auto max-w-full min-w-0 items-center rounded-control border border-line-control bg-field px-1 py-0.5 text-left text-xs hover:border-line-strong focus-visible:outline-2 focus-visible:outline-ring"
      >
        {value ? (
          // Coloured as CelField's chips are: by where the value comes from, quiet at rest.
          <span
            {...kindScope(chipFamily(root, typeOf))}
            className="min-w-0 max-w-full rounded-control bg-selected [overflow-wrap:anywhere] px-1.5 font-mono"
          >
            <span className={`text-kind ${KIND_MOTION}`}>{root}</span>
            {words.slice(root.length)}
          </span>
        ) : (
          <span className="text-ink-subtle">Choose a value</span>
        )}
      </button>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <input
        // biome-ignore lint/a11y/noAutofocus: the person just pressed the chip to type here
        autoFocus
        name={name}
        role="combobox"
        aria-label={label}
        aria-expanded
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={count > 0 ? `${listId}-${active}` : undefined}
        value={text}
        placeholder="quote.amount"
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (moveActive(event, { count, active, setActive, edges: false })) return;
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setText(value);
            close();
          }
        }}
        className="min-h-9 w-full min-w-0 rounded-control border border-line-control bg-field px-2 py-1 font-mono text-code-sm text-ink focus-visible:outline-2 focus-visible:outline-ring"
      />
      <div
        id={listId}
        role="listbox"
        aria-label={`${label}, choices`}
        className="m-0 max-h-48 list-none overflow-y-auto rounded-control border border-line bg-surface p-1"
      >
        {shown.map((one, at) => (
          // biome-ignore lint/a11y/useFocusableInteractive: the input keeps focus and points at the option
          // biome-ignore lint/a11y/useKeyWithClickEvents: the input's own keys choose
          <div
            key={one.path}
            id={`${listId}-${at}`}
            role="option"
            aria-selected={at === active}
            // The input keeps focus, so that what is typed is not lost on the way.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => pick(one.path)}
            className={`flex min-w-0 cursor-default flex-wrap items-baseline justify-between gap-x-2 rounded-inner px-2 py-1 ${at === active ? "bg-action-soft" : ""}`}
          >
            <span className="min-w-0 break-all font-mono text-code-sm">{chipWords(one.path)}</span>
            <span className="text-meta text-ink-muted">
              {one.words}
              {one.optional ? ", optional" : ""}
            </span>
          </div>
        ))}
        {own ? (
          // biome-ignore lint/a11y/useFocusableInteractive: the input keeps focus and points at the option
          // biome-ignore lint/a11y/useKeyWithClickEvents: the input's own keys choose
          <div
            id={`${listId}-${shown.length}`}
            role="option"
            aria-selected={active === shown.length}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => pick(own)}
            className={`min-w-0 cursor-default break-all rounded-inner px-2 py-1 text-body-sm ${active === shown.length ? "bg-action-soft" : ""}`}
          >
            Use <span className="font-mono">{own}</span>
          </div>
        ) : null}
        {count === 0 ? (
          <div role="presentation" className="px-2 py-1 text-body-sm text-ink-muted">
            Nothing here yet. Type a name such as quote.amount.
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** A list of texts typed with commas between: held as typed, so a comma on the way is not lost. */
function TextsField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string[];
  onChange: (items: string[]) => void;
}) {
  const [text, setText] = useState(value.join(", "));
  const held = useRef(value);
  useEffect(() => {
    if (JSON.stringify(held.current) !== JSON.stringify(value)) setText(value.join(", "));
    held.current = value;
  }, [value]);
  return (
    <TextField
      name={label}
      label={label}
      value={text}
      hint="Separate the values with commas."
      onChange={(next) => {
        setText(next);
        const items = next
          .split(",")
          .map((one) => one.trim())
          .filter(Boolean);
        held.current = items;
        onChange(items);
      }}
    />
  );
}

/** The value of a condition, by what its operator and the value's type call for. */
function ValueControl({
  condition,
  type,
  field,
  name,
  label,
  onChange,
}: {
  label: string;
  condition: Condition;
  type: Parameters<typeof valueKind>[1];
  field: string;
  name: string;
  onChange: (change: Partial<Condition>) => void;
}) {
  let kind = valueKind(condition.op, type);
  const { value, to } = condition;
  // A value that is not the kind the control writes (written by hand) is shown as the expression it is.
  if (value.trim() !== "") {
    if (kind === "text" && textOf(value) === undefined) kind = "cel";
    if (kind === "enum" && textOf(value) === undefined) kind = "cel";
    if (kind === "number" && numberOf(value) === undefined) kind = "cel";
    if ((kind === "texts" || kind === "enums") && textsOf(value) === undefined) kind = "cel";
    if (kind === "range" && (numberOf(value) === undefined || numberOf(to) === undefined))
      kind = "cel";
    if (kind === "time" && value !== "now" && instantOf(value) === undefined) kind = "cel";
  }
  switch (kind) {
    case "none":
      return null;
    case "text": {
      const typed = textOf(value) ?? "";
      return (
        <div className="flex min-w-0 flex-col gap-1">
          <CompactInput
            name={`${name}-value`}
            label={label}
            placeholder="Value"
            value={typed}
            onChange={(next) => onChange({ value: next === "" ? "" : quoted(next) })}
          />
          {/* A long text does not fit its one-line box: it is also shown whole, wrapped. */}
          {typed.length > 28 ? (
            <p className="m-0 break-all text-meta text-ink-muted">{typed}</p>
          ) : null}
        </div>
      );
    }
    case "number":
      return (
        <CompactInput
          name={`${name}-value`}
          type="number"
          label={label}
          placeholder="Value"
          value={numberOf(value) === undefined ? "" : String(numberOf(value))}
          onChange={(next) =>
            onChange({
              value:
                next.trim() === "" || Number.isNaN(Number(next)) ? "" : numberLiteral(Number(next)),
            })
          }
        />
      );
    case "range":
      return (
        <div className="flex flex-wrap gap-1.5">
          <CompactInput
            name={`${name}-from`}
            type="number"
            label={`${label} from`}
            placeholder="From"
            value={numberOf(value) === undefined ? "" : String(numberOf(value))}
            onChange={(next) =>
              onChange({
                value:
                  next.trim() === "" || Number.isNaN(Number(next))
                    ? ""
                    : numberLiteral(Number(next)),
              })
            }
          />
          <CompactInput
            name={`${name}-to`}
            type="number"
            label={`${label} to`}
            placeholder="To"
            value={numberOf(to) === undefined ? "" : String(numberOf(to))}
            onChange={(next) =>
              onChange({
                to:
                  next.trim() === "" || Number.isNaN(Number(next))
                    ? ""
                    : numberLiteral(Number(next)),
              })
            }
          />
        </div>
      );
    case "enum": {
      const choices = type?.kind === "string" ? (type.enum ?? []) : [];
      const now = textOf(value) ?? "";
      return (
        <CompactSelect
          name={`${name}-value`}
          label={label}
          value={now}
          options={[
            { value: "", label: "Choose a value" },
            ...(now && !choices.includes(now) ? [{ value: now, label: now }] : []),
            ...choices.map((one) => ({ value: one, label: one })),
          ]}
          onChange={(next) => onChange({ value: next === "" ? "" : quoted(next) })}
        />
      );
    }
    case "enums": {
      const choices = type?.kind === "string" ? (type.enum ?? []) : [];
      return (
        <MultiSelectField
          label="Values"
          value={textsOf(value) ?? []}
          options={choices.map((one) => ({ value: one, label: one }))}
          onChange={(next) => onChange({ value: textsLiteral(next) })}
        />
      );
    }
    case "texts":
      return (
        <TextsField
          label="Values"
          value={textsOf(value) ?? []}
          onChange={(items) => onChange({ value: textsLiteral(items) })}
        />
      );
    case "time": {
      const instant = instantOf(value);
      return (
        <div className="flex min-w-0 flex-col gap-2">
          <SelectField
            name={`${name}-when`}
            label={`${label}, compared with`}
            labelHidden
            value={value === "now" || value === "" ? "now" : "date"}
            options={[
              { value: "now", label: "Now" },
              { value: "date", label: "A date and time" },
            ]}
            onChange={(next) =>
              onChange({ value: next === "now" ? "now" : instantLiteral(new Date().toISOString()) })
            }
          />
          {value !== "now" && value !== "" ? (
            <DateField
              name={`${name}-date`}
              label={`${label}, date and time (UTC)`}
              labelHidden
              withTime
              timeZone="UTC"
              value={instant ?? ""}
              onChange={(next) => onChange({ value: next ? instantLiteral(next) : "" })}
            />
          ) : null}
        </div>
      );
    }
    default:
      return (
        <div className="flex min-w-0 flex-col gap-2">
          <CelField
            name={`${name}-value`}
            field={field}
            label={condition.op === "between" ? "From" : "Value"}
            value={value}
            preview={false}
            placeholder="A value or an expression"
            onChange={(next) => onChange({ value: next })}
          />
          {condition.op === "between" ? (
            <CelField
              name={`${name}-to`}
              field={field}
              label="To"
              value={to}
              preview={false}
              placeholder="A value or an expression"
              onChange={(next) => onChange({ to: next })}
            />
          ) : null}
        </div>
      );
  }
}

/** "+ And", "+ Or": dashed, as the drawer's other ways to add are. */
const ADD =
  "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-control border border-line-strong border-dashed bg-transparent px-3 text-body-sm text-ink-muted hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ring";

/** A link-like button: "Write as an expression", "Show as a sentence". */
const LINKISH =
  "cursor-pointer self-start bg-transparent p-0 text-body-sm text-ink underline underline-offset-2 hover:text-action focus-visible:outline-2 focus-visible:outline-ring";

function ConditionRow({
  index,
  name,
  field,
  condition,
  options,
  onChange,
  onRemove,
  first,
  join,
  removable,
  scope,
}: {
  index: number;
  name: string;
  field: string;
  condition: Condition;
  options: PathOption[];
  onChange: (next: Condition) => void;
  onRemove: () => void;
  first: boolean;
  join: "and" | "or";
  removable: boolean;
  scope: ReturnType<typeof useFlowScope>["scope"];
}) {
  const found = lookup(condition.path, scope);
  const type = found?.type;
  const ops = operatorsFor(type, found?.optional ?? false);
  const incomplete = !isComplete(condition, scope);
  const set = (change: Partial<Condition>) => onChange({ ...condition, ...change });
  const n = index + 1;
  const tag = condition.path ? typeTag(type) : undefined;
  const hasValue = condition.path !== "" && valueKind(condition.op, type) !== "none";
  const wide =
    hasValue && ["cel", "enums", "texts", "time", "range"].includes(valueKind(condition.op, type));
  // A yes/no value is true or false: two halves, as the design draws them, not a list.
  const yesNo = ops.length === 2 && ops[0]?.op === "true" && ops[1]?.op === "false";
  const chooseOp = (next: string) => {
    if (!next) return;
    const op = next as Op;
    const same = valueKind(op, type) === valueKind(condition.op, type);
    set({ op, ...(same ? {} : { value: startingValue(op, type), to: "" }) });
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset's own box would not stack as the rows do
    <div role="group" aria-label={`Condition ${n}`} className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {first ? null : <span className="shrink-0 text-xs text-ink-muted">{join}</span>}
        <div className="min-w-0 max-w-full flex-[0_1_auto]">
          <PathPicker
            name={name}
            label={`Condition ${n}: field`}
            value={condition.path}
            options={options}
            onChange={(path) => {
              const next = lookup(path, scope);
              const allowed = operatorsFor(next?.type, next?.optional ?? false).map(
                (one) => one.op,
              );
              if (allowed.includes(condition.op)) {
                // The same operator: what was typed stays when the value is still the same kind of thing.
                const same = valueKind(condition.op, next?.type) === valueKind(condition.op, type);
                onChange({ ...condition, path, ...(same ? {} : { value: "", to: "" }) });
              } else {
                const op = (allowed[0] ?? "is") as Op;
                onChange({ ...condition, path, op, value: startingValue(op, next?.type), to: "" });
              }
            }}
          />
        </div>
        {tag ? (
          <span className="shrink-0 rounded-inner border border-line px-1 font-mono text-meta text-ink-muted">
            {tag}
          </span>
        ) : null}
        {removable ? (
          <button
            type="button"
            aria-label={`Remove condition ${n}`}
            title="Remove condition"
            onClick={onRemove}
            className="ml-auto inline-flex size-6 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ring"
          >
            <X size={14} aria-hidden />
          </button>
        ) : null}
      </div>
      {condition.path === "" ? null : yesNo ? (
        <div className="flex min-w-0 [&>fieldset]:flex [&>fieldset]:w-full [&_label]:flex-1">
          <SegmentedControl
            label={`Condition ${n}: operator`}
            value={condition.op === "false" ? "false" : "true"}
            options={[
              { value: "true", label: "is true" },
              { value: "false", label: "is false" },
            ]}
            onChange={chooseOp}
          />
        </div>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <CompactSelect
            name={`${name}-op`}
            label={`Condition ${n}: operator`}
            value={ops.some((one) => one.op === condition.op) ? condition.op : ""}
            options={[
              ...(ops.some((one) => one.op === condition.op)
                ? []
                : [{ value: "", label: "Choose how it compares" }]),
              ...ops.map((one) => ({ value: one.op, label: one.label })),
            ]}
            onChange={chooseOp}
          />
          {hasValue && !wide ? (
            <div className="flex min-w-0 max-w-full flex-col">
              <ValueControl
                label={`Condition ${n}: value`}
                condition={condition}
                type={type}
                field={field}
                name={name}
                onChange={set}
              />
            </div>
          ) : null}
        </div>
      )}
      {wide ? (
        <div className="min-w-0">
          <ValueControl
            label={`Condition ${n}: value`}
            condition={condition}
            type={type}
            field={field}
            name={name}
            onChange={set}
          />
        </div>
      ) : null}
      {incomplete && condition.path ? (
        <p className="m-0 text-meta text-ink-subtle">
          Not finished: left out until it has a value.
        </p>
      ) : null}
    </div>
  );
}

const blankSentence = (): Sentence => ({ join: "and", conditions: [blank()] });

/**
 * The editor of one case's `when` (board 11, "Editing a case"): "Goes this way when", each
 * condition a value chip with its type and an operator that fits the type, "+ And" and "+ Or",
 * what the last test run said, and "Write as an expression" for anything a sentence cannot say.
 * `when` is the case's one CEL string and is all that is saved.
 */
export function CaseSentenceEditor({
  index,
  name,
  when,
  took,
  onChange,
}: {
  index: number;
  name: string;
  when: string;
  /** The case the test run left the branch by, or undefined when there is no run or it did not reach it. */
  took?: string | undefined;
  onChange: (when: string) => void;
}) {
  const field = `cases/${index}/when`;
  const { scope } = useFlowScope(field);
  const options = useMemo(() => scopePaths(scope), [scope]);
  const [mode, setMode] = useState<"sentence" | "expression">(() =>
    readCase(when, scope) ? "sentence" : "expression",
  );
  const [draft, setDraft] = useState<Sentence>(() => {
    const read = readCase(when, scope);
    return read && read.conditions.length > 0 ? read : blankSentence();
  });
  const keys = useKeys(draft.conditions.length);
  const label = useId();
  const writeLink = useRef<HTMLButtonElement>(null);
  const sentenceLink = useRef<HTMLButtonElement>(null);
  const moved = useRef<"sentence" | "expression" | undefined>(undefined);
  // What this editor wrote last: a `when` that is not it came from outside (undo), and is read again.
  const written = useRef(when);
  useEffect(() => {
    if (when === written.current) return;
    written.current = when;
    const read = readCase(when, scope);
    if (read) setDraft(read.conditions.length > 0 ? read : blankSentence());
    else setMode("expression");
  }, [when, scope]);
  // The link that changes the view keeps the focus on the way back, so the keyboard is not lost.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the view changes
  useEffect(() => {
    if (moved.current === "sentence") writeLink.current?.focus();
    if (moved.current === "expression") sentenceLink.current?.focus();
    moved.current = undefined;
  }, [mode]);

  const edit = (next: Sentence) => {
    setDraft(next);
    const finished = writeCase({
      ...next,
      conditions: next.conditions.filter((one) => isComplete(one, scope)),
    });
    if (finished !== when) {
      written.current = finished;
      onChange(finished);
    }
  };
  const readable = readCase(when, scope) !== null;
  const many = draft.conditions.length > 1;
  const first = draft.conditions[0];
  const typeOfFirst = first ? lookup(first.path, scope)?.type : undefined;
  const note = <CaseRunNote when={when} name={name} took={took} />;

  if (mode === "expression") {
    return (
      // biome-ignore lint/a11y/useSemanticElements: a fieldset's own box would not stack as the rows do
      <div role="group" aria-label={`Case ${name}`} className="flex min-w-0 flex-col gap-3">
        <CelField
          name={`when-${index}`}
          field={field}
          label="Goes this way when"
          expect="bool"
          value={when}
          onChange={(next) => {
            written.current = next;
            onChange(next);
          }}
        />
        {note}
        {readable ? (
          <button
            ref={sentenceLink}
            type="button"
            className={LINKISH}
            onClick={() => {
              const read = readCase(when, scope);
              if (read) setDraft(read.conditions.length > 0 ? read : blankSentence());
              moved.current = "sentence";
              setMode("sentence");
            }}
          >
            Show as a sentence
          </button>
        ) : (
          <p className="m-0 break-words text-meta text-ink-muted">
            A sentence cannot say this one, so it stays an expression.
          </p>
        )}
      </div>
    );
  }
  const add = (join: "and" | "or") => edit({ join, conditions: [...draft.conditions, blank()] });
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset's own box would not stack as the rows do
    <div role="group" aria-label={`Case ${name}`} className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-col gap-1.5">
        <span id={label} className="text-body-sm font-medium text-ink">
          Goes this way when
        </span>
        {/* biome-ignore lint/a11y/useSemanticElements: a fieldset's own box would not stack as the rows do */}
        <div
          role="group"
          aria-labelledby={label}
          // The help under it is shown while a condition has the focus (the drawer's rule).
          data-field=""
          className="flex min-w-0 flex-col gap-3 rounded-panel border border-line bg-sunken p-3"
        >
          {draft.conditions.map((condition, at) => (
            <ConditionRow
              key={keys.keys[at]}
              index={at}
              name={at === 0 ? `when-${index}` : `when-${index}-${at}`}
              field={field}
              condition={condition}
              options={options}
              scope={scope}
              first={at === 0}
              join={draft.join}
              removable={draft.conditions.length > 1}
              onChange={(next) =>
                edit({
                  ...draft,
                  conditions: draft.conditions.map((one, i) => (i === at ? next : one)),
                })
              }
              onRemove={() => {
                keys.remove(at);
                edit({ ...draft, conditions: draft.conditions.filter((_, i) => i !== at) });
              }}
            />
          ))}
          <p data-help="" className="m-0 text-meta text-ink-muted">
            {operatorHelp(typeOfFirst)}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {/* With two or more, all are joined one way: the other is chosen beside them. */}
        {!many || draft.join === "and" ? (
          <button type="button" className={ADD} onClick={() => add("and")}>
            <Plus size={14} aria-hidden /> And
          </button>
        ) : null}
        {!many || draft.join === "or" ? (
          <button type="button" className={ADD} onClick={() => add("or")}>
            <Plus size={14} aria-hidden /> Or
          </button>
        ) : null}
        {many ? (
          <SegmentedControl
            size="small"
            label="And / or"
            value={draft.join}
            options={[
              { value: "and", label: "And" },
              { value: "or", label: "Or" },
            ]}
            onChange={(join) => edit({ ...draft, join })}
          />
        ) : null}
      </div>
      {note}
      <button
        ref={writeLink}
        type="button"
        className={LINKISH}
        onClick={() => {
          moved.current = "expression";
          setMode("expression");
        }}
      >
        Write as an expression
      </button>
    </div>
  );
}

/**
 * The test run's line in a case's editor: what the condition gave, and whether the run went this
 * way, in the success colour when it did. `took` is the case the step recorded as taken. With no
 * run there is nothing to say, and nothing is claimed (POLISH-001).
 */
export function CaseRunNote({
  when,
  name,
  took,
}: {
  when: string;
  name: string;
  /** The case the run's step left by, or undefined when the step has not run. */
  took: string | undefined;
}) {
  const answer = useAnswer(when, undefined);
  const line = "m-0 min-w-0 break-words text-meta";
  const went = took === name;
  if (!answer || (!answer.error && !("value" in answer))) {
    // What the run recorded stands even when the condition cannot be worked out again.
    return went ? (
      <p className={`${line} text-success`} role="status">
        Test run: the run went this way.
      </p>
    ) : null;
  }
  if (answer.error) {
    return (
      <p className={`${line} ${went ? "text-success" : "text-ink-muted"}`} role="status">
        Test run: not worked out. {answer.error}
        {went ? " The run went this way." : ""}
      </p>
    );
  }
  if (typeof answer.value !== "boolean") {
    return (
      <p className={`${line} text-danger`} role="status">
        Test run: not worked out, since a case must give true or false.
      </p>
    );
  }
  const gave = answer.value ? "true" : "false";
  const way =
    took === undefined
      ? ", but the run did not reach this step"
      : went
        ? ", so the run went this way"
        : answer.value
          ? ", but an earlier case held first, so the run did not go this way"
          : ", so the run did not go this way";
  return (
    <p className={`${line} ${went ? "text-success" : "text-ink-muted"}`} role="status">
      Test run: {gave}
      {way}
    </p>
  );
}
