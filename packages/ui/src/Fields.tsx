import { Field } from "@base-ui/react/field";
import { moneyText, parseMoney } from "@volvel/widgets";
import { typedNumberProblem } from "@volvel/widgets/internal/json";
import { ChevronDown } from "lucide-react";
import type {
  ChangeEvent,
  ClipboardEvent,
  ComponentProps,
  DragEvent,
  FormEvent,
  KeyboardEvent,
  ReactNode,
} from "react";
import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { hasBreaks, withItsBreaks } from "./breaks.ts";
import { DateInput } from "./DateInput.tsx";
import { HALF_TYPED } from "./halfTyped.ts";
import { useStill } from "./still.ts";
import { TermText } from "./Term.tsx";

/** A control's own box. An invalid one has a danger edge, beside the words that say why. */
export const control =
  "h-control w-full rounded-control border border-line-control bg-field px-3 text-ink placeholder:text-ink-muted/70 disabled:opacity-60 data-[invalid]:border-danger aria-[invalid=true]:border-danger";

/** A select's own box: the native control, drawn flat so the chevron beside it is the kit's. */
const selectControl = `${control} appearance-none pr-8`;

/** The chevron a select shows at its end. It takes no pointer: the select under it does. */
function Chevron() {
  return (
    <ChevronDown
      aria-hidden="true"
      size={14}
      className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-ink-muted"
    />
  );
}

/**
 * A field whose label sits inside its box, before the value: "Clinic  All".
 * For a filter bar and other rows of small controls. The label is a real
 * label, so the control keeps its name; the box takes the focus ring.
 */
function InlineFrame({
  label,
  hint,
  error,
  children,
  chevron = false,
}: Omit<Common, "hint"> & { hint: string | undefined; children: ReactNode; chevron?: boolean }) {
  return (
    <Field.Root invalid={error !== undefined} data-field-root="" className="flex flex-col gap-1">
      <div className="relative flex h-control items-center gap-2 rounded-control border border-line-control bg-field px-3 text-body-sm has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus has-[[data-invalid]]:border-danger">
        <Field.Label className="shrink-0 font-normal text-ink-muted">{label}</Field.Label>
        {children}
        {chevron ? <Chevron /> : null}
      </div>
      {hint ? (
        <Field.Description data-help="" className="m-0 text-body-sm text-ink-muted">
          <TermText>{hint}</TermText>
        </Field.Description>
      ) : null}
      {error ? (
        <Field.Error match role="alert" className="m-0 text-body-sm text-danger">
          {error}
        </Field.Error>
      ) : null}
    </Field.Root>
  );
}

/** What a control inside an `InlineFrame` is drawn with: no box of its own. */
const bare =
  "h-full min-w-0 flex-1 appearance-none bg-transparent text-ink outline-none! placeholder:text-ink-muted/70 focus-visible:outline-none! disabled:opacity-60";

interface Common {
  label: string;
  /** Shown under the control. Says what is expected, not what went wrong. It stays beside an error. */
  hint?: string;
  error?: string | undefined;
  /**
   * For a field in a toolbar, beside others whose purpose its placeholder or
   * value makes plain: the label is read, not shown (P4-1).
   */
  labelHidden?: boolean;
  /**
   * The label sits inside the box, before the value, as in a filter bar:
   * "Clinic  All". The hint and the error stay under it.
   */
  inline?: boolean;
}

const Beside = createContext<ReactNode>(null);

/**
 * Which marks a field's label carries. The console marks both ("optional" on what may be left
 * out, as the pattern library has it). A form made for the people who use an app marks only what
 * is required, with an asterisk, as board 5 draws it.
 */
const Marks = createContext<"both" | "required">("both");
export const FieldMarks = Marks.Provider;

/**
 * Puts something beside the label of the field inside it: the ⓘ that says
 * more about the field. It sits next to the label and not in it, since a
 * label may hold only the control it names.
 */
export function FieldHelp({ help, children }: { help: ReactNode; children: ReactNode }) {
  return <Beside.Provider value={help}>{children}</Beside.Provider>;
}

/**
 * A field's label, its control, what is expected and what went wrong (08 §3.30).
 * The error and the hint are tied to the control by `aria-describedby`, so a
 * screen reader reads them on reaching it. A required field is marked; one
 * marked `required={false}` says it is optional. The marks are for the eye: the
 * control's `required` is what assistive technology announces, so a field's
 * name stays its label.
 */
export function FieldFrame({
  label,
  hint,
  error: problem,
  required,
  labelHidden = false,
  ids,
  children,
}: Common & {
  required?: boolean | undefined;
  /**
   * For a control that is not a form element of its own, such as a code editor: the ids to tie
   * the label, the hint and the error to it, which it then names itself.
   */
  ids?: { control: string; hint: string; error: string } | undefined;
  children: ReactNode;
}) {
  const beside = useContext(Beside);
  const marks = useContext(Marks);
  const error = useStill(problem);
  // A label that says "(optional)" in its words is not marked again: the console showed both.
  const says = typeof label === "string" && /\(optional\)/i.test(label);
  return (
    <Field.Root invalid={error !== undefined} data-field-root="" className="flex flex-col gap-1">
      <div className={labelHidden ? "sr-only" : "flex items-baseline gap-1 text-body-sm"}>
        <Field.Label className="font-medium text-ink" {...(ids ? { htmlFor: ids.control } : {})}>
          {label}
        </Field.Label>
        {beside && !labelHidden ? (
          // The help is for this field. A field inside this one gets none of it.
          <Beside.Provider value={null}>
            <span className="self-center">{beside}</span>
          </Beside.Provider>
        ) : null}
        {/* Seen, not read: the control's own `required` is what a screen reader says. */}
        {required === true ? (
          <span aria-hidden="true" className="text-danger">
            *
          </span>
        ) : required === false && marks === "both" && !says ? (
          <span aria-hidden="true" className="text-ink-subtle">
            optional
          </span>
        ) : null}
      </div>
      {children}
      {hint ? (
        <Field.Description
          data-help=""
          {...(ids ? { id: ids.hint } : {})}
          className="m-0 text-body-sm text-ink-muted"
        >
          <TermText>{hint}</TermText>
        </Field.Description>
      ) : null}
      {error ? (
        <Field.Error
          match
          role="alert"
          {...(ids ? { id: ids.error } : {})}
          className="m-0 text-body-sm text-danger"
        >
          {error}
        </Field.Error>
      ) : null}
    </Field.Root>
  );
}

/**
 * A limit on length is said at the field and refused, never cut: the box takes what is typed or
 * pasted, the count shows near the limit, and past it the field says how far over it is. The
 * native `maxLength` is not set, since it drops the rest of a paste without a word.
 */
function lengthLimit(value: string | undefined, max: number | undefined, always: boolean) {
  if (max === undefined) return { error: undefined, count: undefined };
  const length = (value ?? "").length;
  const over = length > max;
  return {
    error: over ? `Use at most ${max} characters. This is ${length}.` : undefined,
    count: always || over || length >= max * 0.8 ? `${length} of ${max}` : undefined,
  };
}

/** The count and the refusal of a limit, for a box that is not a `TextField`: said under or beside it. */
export function LimitNote({
  value,
  max,
  always = false,
  className = "",
}: {
  value: string;
  max: number;
  always?: boolean;
  className?: string;
}) {
  const limit = lengthLimit(value, max, always);
  if (!limit.count) return null;
  return (
    <span
      data-field-count=""
      {...(limit.error ? { role: "alert" } : {})}
      className={`${countClass} ${limit.error ? "text-danger" : ""} ${className}`}
    >
      {limit.error ?? limit.count}
    </span>
  );
}

/** Whether a text is past its limit: what a save of it refuses. */
export const pastLimit = (value: string, max: number) => value.length > max;

const countClass = "text-right text-meta text-ink-muted tabular-nums";

export interface TextFieldProps extends Common {
  name: string;
  type?: "text" | "email" | "password" | "number" | "date";
  value?: string;
  placeholder?: string;
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  /** With a `maxLength`: says how many letters are typed of how many, under the box. */
  showCount?: boolean;
  autoComplete?: string;
  disabled?: boolean;
  /** Shown and selectable, not editable. */
  readOnly?: boolean;
  onChange?: (value: string) => void;
  /** For a field whose Enter does something of its own, such as adding what is typed to a list. */
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  /** For a field that takes a paste or a drop itself: the box drops the line breaks of either. */
  onPaste?: (event: ClipboardEvent<HTMLInputElement>) => void;
  onDrop?: (event: DragEvent<HTMLInputElement>) => void;
}

/**
 * A text of one line. A value that has several lines is shown in a box of several lines, with its
 * lines: a one-line box drops the breaks, and the next letter typed would save them joined. Enter
 * is then a new line. The box stays while the person types, also when they take the last break
 * out, so that the focus is not lost. An email, a number, a day, a password, and a field whose
 * Enter does something of its own are always one line.
 */
export function TextField({
  label,
  hint,
  error,
  onChange,
  labelHidden = false,
  inline = false,
  showCount = false,
  maxLength,
  ...input
}: TextFieldProps) {
  const limit = lengthLimit(input.value, maxLength, showCount);
  error = error ?? limit.error;
  const { type, value, onKeyDown, onPaste, onDrop, ...shared } = input;
  // What came from outside, and what was last typed here. Any other value is a new one from outside.
  const text = useRef<{ given: string | undefined; typed: string | undefined; lines: boolean }>({
    given: undefined,
    typed: undefined,
    lines: false,
  });
  if ((value ?? "") !== (text.current.typed ?? "")) {
    text.current = { given: value, typed: value, lines: hasBreaks(value) };
  }
  const plain = (type ?? "text") === "text" && !onKeyDown && !onPaste && !onDrop;
  if (labelHidden && input.placeholder === undefined) input.placeholder = label;
  if (plain && text.current.lines) {
    return (
      <FieldFrame
        label={label}
        {...(hint ? { hint } : {})}
        error={error}
        required={input.required}
        labelHidden={labelHidden}
      >
        <LinesBox
          {...shared}
          {...(input.placeholder === undefined ? {} : { placeholder: input.placeholder })}
          value={value?.replace(/\r\n?/g, "\n")}
          rows={2}
          maxRows={TEXT_AREA_MAX_ROWS}
          onChange={(next) => {
            const typed = withItsBreaks(next, text.current.given);
            text.current.typed = typed;
            onChange?.(typed);
          }}
        />
        {limit.count ? (
          <span data-field-count="" className={countClass}>
            {limit.count}
          </span>
        ) : null}
      </FieldFrame>
    );
  }
  if (inline) {
    return (
      <InlineFrame label={label} hint={hint} error={error}>
        <Field.Control
          {...input}
          className={bare}
          onChange={(event: ChangeEvent<HTMLInputElement>) => onChange?.(event.currentTarget.value)}
        />
      </InlineFrame>
    );
  }
  return (
    <FieldFrame
      label={label}
      {...(hint ? { hint } : {})}
      error={error}
      required={input.required}
      labelHidden={labelHidden}
    >
      <Field.Control
        {...input}
        className={control}
        onChange={(event: ChangeEvent<HTMLInputElement>) => onChange?.(event.currentTarget.value)}
      />
      {limit.count ? (
        <span data-field-count="" className={countClass}>
          {limit.count}
        </span>
      ) : null}
    </FieldFrame>
  );
}

export interface SelectFieldProps extends Common {
  name: string;
  value?: string;
  required?: boolean;
  disabled?: boolean;
  /**
   * With `group`, the options of one group are listed together under its name. A `disabled` one
   * is listed, grayed, with its reason in its label ("status · text, needs a date").
   */
  options: { value: string; label: string; group?: string; disabled?: boolean }[];
  onChange?: (value: string) => void;
  /** Drawn inside the box before the value: the table's icon, as the boards' selects have it. */
  icon?: ReactNode;
}

/** A native select: it works with every keyboard, screen reader and phone as it is. */
export function SelectField({
  label,
  hint,
  error,
  options,
  onChange,
  labelHidden = false,
  inline = false,
  icon,
  ...select
}: SelectFieldProps) {
  const option = (one: (typeof options)[number]) => (
    <option key={one.value} value={one.value} disabled={one.disabled}>
      {one.label}
    </option>
  );
  // Options without a group first, as they come; then each group, in the order it first comes.
  const groups = [...new Set(options.flatMap((one) => (one.group ? [one.group] : [])))];
  const choices = [
    ...options.filter((one) => !one.group).map(option),
    ...groups.map((group) => (
      <optgroup key={`group:${group}`} label={group}>
        {options.filter((one) => one.group === group).map(option)}
      </optgroup>
    )),
  ];
  if (inline) {
    return (
      <InlineFrame label={label} hint={hint} error={error} chevron>
        <Field.Control
          render={
            <select
              {...select}
              className={`${bare} pr-6`}
              onChange={(event) => onChange?.(event.currentTarget.value)}
            >
              {choices}
            </select>
          }
        />
      </InlineFrame>
    );
  }
  return (
    <FieldFrame
      label={label}
      {...(hint ? { hint } : {})}
      error={error}
      required={select.required}
      labelHidden={labelHidden}
    >
      <div className="relative">
        {icon ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 flex -translate-y-1/2 text-ink-muted"
          >
            {icon}
          </span>
        ) : null}
        <Field.Control
          render={
            <select
              {...select}
              className={icon ? `${selectControl} pl-10` : selectControl}
              onChange={(event) => onChange?.(event.currentTarget.value)}
            >
              {choices}
            </select>
          }
        />
        <Chevron />
      </div>
    </FieldFrame>
  );
}

export interface TextAreaFieldProps extends Common {
  name: string;
  value?: string;
  /** The fewest lines it shows. It grows from there with what it holds. */
  rows?: number;
  /** The most lines it grows to before its text scrolls. */
  maxRows?: number;
  placeholder?: string;
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  disabled?: boolean;
  onChange?: (value: string) => void;
  /** The field was left. */
  onBlur?: () => void;
}

/** How tall a text area grows by itself, in lines. */
export const TEXT_AREA_MAX_ROWS = 12;

/**
 * Makes a text area as tall as its text, between its `rows` and `maxRows`
 * lines. The handle in its corner still drags it to any height, and a field
 * its reader has dragged is left at the height they gave it.
 */
export function useGrowing(value: string | undefined, maxRows: number) {
  const area = useRef<HTMLTextAreaElement>(null);
  // The height last given here. Any other height is one the reader dragged it to.
  const given = useRef<number | undefined>(undefined);
  const fit = useCallback(() => {
    const node = area.current;
    if (!node) return;
    if (given.current !== undefined && Math.abs(node.offsetHeight - given.current) > 1) return;
    node.style.height = "auto";
    const style = getComputedStyle(node);
    const line = Number.parseFloat(style.lineHeight);
    // Nothing is laid out, as in a test with no browser: leave it to its rows.
    if (node.scrollHeight === 0 || Number.isNaN(line)) return;
    const edges = node.offsetHeight - node.clientHeight;
    const padding = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
    const most = line * maxRows + padding;
    const wanted = Math.min(node.scrollHeight, most);
    // Never shorter than its rows, which is the height it has with none set.
    const height = Math.max(wanted + edges, node.offsetHeight);
    node.style.height = `${height}px`;
    node.style.overflowY = node.scrollHeight > most ? "auto" : "hidden";
    given.current = node.offsetHeight;
  }, [maxRows]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: new text is the reason to measure again
  useLayoutEffect(fit, [fit, value]);
  return { area, fit };
}

/** The box of a text of several lines, inside its frame. */
function LinesBox({
  rows,
  maxRows,
  onChange,
  ...area
}: Omit<ComponentProps<"textarea">, "onChange" | "value" | "ref"> & {
  rows: number;
  maxRows: number;
  value: string | undefined;
  onChange: ((value: string) => void) | undefined;
}) {
  const growing = useGrowing(area.value, Math.max(rows, maxRows));
  return (
    <Field.Control
      render={
        <textarea
          {...area}
          ref={growing.area}
          rows={rows}
          className={`${control} h-auto resize-y py-1.5`}
          onInput={growing.fit}
          onChange={(event) => onChange?.(event.currentTarget.value)}
        />
      }
    />
  );
}

/** Text that runs over several lines. */
export function TextAreaField({
  label,
  hint,
  error,
  rows = 4,
  maxRows = TEXT_AREA_MAX_ROWS,
  onChange,
  maxLength,
  ...area
}: TextAreaFieldProps) {
  const limit = lengthLimit(area.value, maxLength, false);
  error = error ?? limit.error;
  return (
    <FieldFrame label={label} {...(hint ? { hint } : {})} error={error} required={area.required}>
      <LinesBox {...area} value={area.value} rows={rows} maxRows={maxRows} onChange={onChange} />
      {limit.count ? (
        <span data-field-count="" className={countClass}>
          {limit.count}
        </span>
      ) : null}
    </FieldFrame>
  );
}

/** What the box shows for a number. Nothing for no number. */
function numberText(value: number | undefined): string {
  return value === undefined ? "" : String(value);
}

/** The number typed in the box. Undefined for an empty box or text that is not a number. */
function typedNumber(text: string): number | undefined {
  if (text.trim() === "") return undefined;
  const number = Number(text);
  return Number.isNaN(number) ? undefined : number;
}

export interface NumberFieldProps extends Common {
  name: string;
  /** The number in the box. Undefined for an empty box. Leave it out to let the box keep its own. */
  value?: number | undefined;
  min?: number;
  max?: number;
  /** The size of one step. Use 1 for whole numbers. */
  step?: number;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  /**
   * Called with the number typed, or undefined when the box was emptied. Half a number ("5e") is
   * neither, nor is one of so many digits that another number would be saved: the field says so,
   * this is not called, and a form that asks `stopAtHalfTyped` is not sent.
   */
  onChange?: (value: number | undefined) => void;
}

export function NumberField(props: NumberFieldProps) {
  const { label, hint, error, value, onChange, labelHidden = false, ...input } = props;
  // The typed text is kept as it is, so that "1." or "-" is not rewritten half-way through.
  // It gives way only when a value is passed in that is not the number it spells.
  const [text, setText] = useState(() => numberText(value));
  // Half a number, or one that would be saved as another, and the value it was typed over: another
  // value passed in replaces it.
  const [typedOver, setTypedOver] = useState<{ value: number | undefined; why: string }>();
  const half = typedOver !== undefined && typedOver.value === value;
  const [left, setLeft] = useState(false);
  const held = !half && "value" in props && typedNumber(text) !== value;
  const read = (box: HTMLInputElement) => {
    // The browser gives half a number as empty, and says that it is not.
    if (box.validity?.badInput === true) {
      setTypedOver({ value, why: "This is not a number." });
      setText("");
      return;
    }
    const long = typedNumberProblem(box.value);
    if (long) {
      setTypedOver({ value, why: long });
      setText(box.value);
      return;
    }
    setTypedOver(undefined);
    setLeft(false);
    setText(box.value);
    onChange?.(typedNumber(box.value));
  };
  return (
    <FieldFrame
      label={label}
      {...(hint ? { hint } : {})}
      error={half && left ? typedOver.why : error}
      required={input.required}
      labelHidden={labelHidden}
    >
      <Field.Control
        {...input}
        type="number"
        {...(half ? { [HALF_TYPED]: "" } : {})}
        value={held ? numberText(value) : text}
        className={`${control} text-right`}
        onBlur={() => setLeft(true)}
        // A form that was sent comes back to the field, which may never have been left.
        onFocus={() => {
          if (half) setLeft(true);
        }}
        onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
          if (event.key === "Enter") setLeft(true);
        }}
        // From half a number to an empty box, or back, the value stays "": no change is told of it.
        onInput={(event: FormEvent<HTMLInputElement>) => {
          const box = event.currentTarget;
          if (box.value === "" && (box.validity?.badInput === true) !== half) read(box);
        }}
        onChange={(event: ChangeEvent<HTMLInputElement>) => read(event.currentTarget)}
      />
    </FieldFrame>
  );
}

export interface MoneyFieldProps extends Common {
  name: string;
  /** The amount as the column keeps it: cents, or whole units when `minorUnits` is false. */
  value?: number | undefined;
  /** An ISO 4217 code: shown beside the box, and used in the words of a problem. Default USD. */
  currency?: string;
  /** The column keeps cents (default). `false`: whole units. */
  minorUnits?: boolean;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  /** Called with the amount as kept (exact, no float error), and the problem in words when what is typed is not an amount. */
  onChange?: (value: number | undefined, problem?: string) => void;
}

/** A symbol for a currency: "$", "€". The code itself where there is none. */
export function symbolOf(currency: string): string {
  try {
    return (
      new Intl.NumberFormat(undefined, {
        style: "currency",
        currency,
        currencyDisplay: "narrowSymbol",
      })
        .formatToParts(0)
        .find((part) => part.type === "currency")?.value ?? currency
    );
  } catch {
    return currency;
  }
}

/**
 * An amount of money: typed as the person writes it ("123.45", or "123,45" where a comma is
 * written), with the currency beside the box. It keeps the amount as the column holds it, exactly
 * (12345 for 123.45 in cents), and says in words what is wrong with text that is not an amount
 * or has more decimals than the currency.
 */
export function MoneyField(props: MoneyFieldProps) {
  const {
    label,
    hint,
    error,
    value,
    onChange,
    currency = "USD",
    minorUnits = true,
    ...input
  } = props;
  const sign = symbolOf(currency);
  const options = { minorUnits, currency };
  const [text, setText] = useState(() => (value === undefined ? "" : moneyText(value, options)));
  const [left, setLeft] = useState(false);
  const read = parseMoney(text, options);
  const typed = read.ok ? read.value : undefined;
  // A value passed in that is not what the box spells replaces it (a reset, another record).
  const held = "value" in props && read.ok && typed !== value;
  const shown = held ? (value === undefined ? "" : moneyText(value, options)) : text;
  const problem = read.ok ? undefined : read.message;
  // An amount of too many digits that is held already is not this person's to correct.
  const asHeld = value !== undefined && text === moneyText(value, options);
  const say = error ?? (!asHeld && (left || text.length > 0) ? problem : undefined);
  return (
    <FieldFrame label={label} {...(hint ? { hint } : {})} error={say} required={input.required}>
      <div className="flex items-center gap-2">
        {/* A currency with no sign of its own has only its code, which stands after the box. */}
        {sign.toUpperCase() === currency.toUpperCase() ? null : (
          <span aria-hidden="true" className="text-body-sm text-ink-muted">
            {sign}
          </span>
        )}
        <Field.Control
          {...input}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={shown}
          className={`${control} min-w-0 flex-1 text-right tabular-nums`}
          onBlur={() => setLeft(true)}
          onChange={(event: ChangeEvent<HTMLInputElement>) => {
            const next = event.currentTarget.value;
            setText(next);
            const parsed = parseMoney(next, options);
            if (parsed.ok) onChange?.(parsed.value);
            else onChange?.(undefined, parsed.message);
          }}
        />
        <span className="w-9 shrink-0 text-body-sm text-ink-muted">{currency}</span>
      </div>
    </FieldFrame>
  );
}

export interface DateFieldProps extends Common {
  name: string;
  /**
   * `2026-03-09`, or with `withTime` a date and time: `2026-03-09T14:30` in the
   * person's local time, or with `timeZone: "UTC"` an instant such as
   * `2026-03-09T14:30:00.000Z`.
   */
  value?: string;
  /** Asks for a time of day as well. */
  withTime?: boolean;
  /**
   * Which clock a time is read and written in. `local`, the default, is the
   * browser's. With `UTC` the field shows UTC times and `value`, `min`, `max`
   * and `onChange` are ISO instants ending in `Z`, so what is stored never
   * depends on where the person is.
   */
  timeZone?: "local" | "UTC";
  /** The earliest and latest values allowed, in the same form as `value`. */
  min?: string;
  max?: string;
  required?: boolean;
  disabled?: boolean;
  onChange?: (value: string) => void;
}

/** An ISO instant as a UTC wall-clock time for a `datetime-local` input. */
export function utcInputValue(instant: string | undefined): string | undefined {
  if (!instant) return instant;
  const date = new Date(instant);
  return Number.isNaN(date.getTime()) ? instant : date.toISOString().slice(0, 16);
}

/** A `datetime-local` input's value, read as UTC, as an ISO instant. */
export function utcInstant(wallClock: string): string {
  if (!wallClock) return "";
  const date = new Date(`${wallClock.length === 16 ? `${wallClock}:00` : wallClock}Z`);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

/**
 * A date, or a date and a time, in the kit's own box: the person's date as words ("Nov 21, 2026"),
 * typed or picked from a calendar (`DateInput`). On a touch screen the button opens the phone's
 * own picker. The value in and out is the string described on `DateFieldProps`.
 */
export function DateField({
  label,
  hint,
  error,
  withTime,
  timeZone = "local",
  onChange,
  labelHidden = false,
  ...input
}: DateFieldProps) {
  const utc = withTime && timeZone === "UTC";
  const [problem, setProblem] = useState<string | undefined>();
  const [own, setOwn] = useState("");
  const controlled = input.value !== undefined;
  const given = controlled ? (input.value ?? "") : own;
  const wall = utc ? (utcInputValue(given) ?? "") : given;
  const range = (edge: string | undefined) => (utc ? utcInputValue(edge) : edge);
  const note = utc ? (hint ? `${hint} Times are in UTC.` : "Times are in UTC.") : hint;
  return (
    <FieldFrame
      label={label}
      {...(note ? { hint: note } : {})}
      error={error ?? problem}
      required={input.required}
      labelHidden={labelHidden}
    >
      <Field.Control
        render={(props) => (
          <DateInput
            boxProps={props as Record<string, unknown>}
            name={input.name}
            value={wall}
            formValue={utc ? utcInstant(wall) : wall}
            {...(withTime ? { withTime } : {})}
            clock={utc ? "UTC" : "local"}
            min={range(input.min)}
            max={range(input.max)}
            required={input.required}
            disabled={input.disabled}
            onProblem={setProblem}
            onChange={(next) => {
              const value = utc ? utcInstant(next) : next;
              if (!controlled) setOwn(value);
              onChange?.(value);
            }}
          />
        )}
      />
    </FieldFrame>
  );
}

export interface CheckboxFieldProps extends Common {
  name: string;
  checked?: boolean;
  required?: boolean;
  disabled?: boolean;
  onChange?: (checked: boolean) => void;
}

/** A yes-or-no choice. The label sits beside the box and can be pressed too. */
export function CheckboxField({ label, hint, error, onChange, ...input }: CheckboxFieldProps) {
  const id = useId();
  const note = error || hint ? `${id}-note` : undefined;
  return (
    <div className="flex flex-col gap-1">
      <label className="flex items-center gap-2 text-body-sm font-medium text-ink">
        <input
          {...input}
          type="checkbox"
          className="size-4 accent-(--vx-action) disabled:opacity-60"
          aria-invalid={error !== undefined}
          aria-describedby={note}
          onChange={(event) => onChange?.(event.currentTarget.checked)}
        />
        {label}
      </label>
      {error ? (
        <p id={note} role="alert" className="m-0 text-body-sm text-danger">
          {error}
        </p>
      ) : hint ? (
        <p id={note} className="m-0 text-body-sm text-ink-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
