import { type ComponentType, createContext, useContext, useId } from "react";
import { control, FieldFrame, useGrowing } from "./Fields.tsx";

/**
 * The kinds of code a field takes. `pem` is a certificate or a key, in the text form that starts
 * with a line of `-----BEGIN`.
 */
export type CodeLanguage = "json" | "yaml" | "xml" | "pem";

/** What the box that holds the code is given: the field's own, and what ties it to its label. */
export interface CodeInputProps {
  /** The id its label, hint and error point to. */
  id: string;
  name: string;
  /** The field's label: the editor's accessible name. */
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: (() => void) | undefined;
  language: CodeLanguage;
  /** The fewest lines it shows, and the most it grows to before it scrolls. */
  rows: number;
  maxRows: number;
  required: boolean;
  disabled: boolean;
  readOnly: boolean;
  invalid: boolean;
  /** The ids of the hint and the error shown under it. */
  describedBy: string | undefined;
  /** Offer "Beautify", for JSON. */
  beautify: boolean;
}

/**
 * The editor a code field draws its box with, given by the app that has one: the console gives
 * its code editor, with colors and the language's errors. Without one, the code is typed in a
 * text box in a monospaced font, so an app served to its users does not load an editor.
 */
export const CodeInputHost = createContext<ComponentType<CodeInputProps> | undefined>(undefined);

export interface CodeFieldProps {
  name: string;
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  value: string;
  onChange?: ((value: string) => void) | undefined;
  onBlur?: (() => void) | undefined;
  language: CodeLanguage;
  /** The fewest lines it shows. It grows from there with what it holds. */
  rows?: number | undefined;
  /** The most lines it grows to before its code scrolls. */
  maxRows?: number | undefined;
  required?: boolean | undefined;
  disabled?: boolean | undefined;
  /** Shown to be read and copied, not changed. */
  readOnly?: boolean | undefined;
  /** Offer "Beautify". On for JSON that can be changed, unless set off. */
  beautify?: boolean | undefined;
}

/** How tall a code field grows by itself, in lines. */
export const CODE_FIELD_MAX_ROWS = 20;

/**
 * A field whose value is code: JSON, YAML, XML or a PEM certificate. It has a label, a hint, an
 * error, and required and disabled, as a text area has. The box is the host's code editor when
 * there is one (`CodeInputHost`), and a monospaced text box when there is none.
 */
export function CodeField({
  name,
  label,
  hint,
  error,
  value,
  onChange,
  onBlur,
  language,
  rows = 4,
  maxRows = CODE_FIELD_MAX_ROWS,
  required,
  disabled = false,
  readOnly = false,
  beautify,
}: CodeFieldProps) {
  const Input = useContext(CodeInputHost) ?? PlainCodeInput;
  const base = useId();
  const ids = { control: `${base}code`, hint: `${base}hint`, error: `${base}error` };
  const describedBy =
    [hint ? ids.hint : undefined, error ? ids.error : undefined].filter(Boolean).join(" ") ||
    undefined;
  return (
    <FieldFrame
      label={label}
      {...(hint ? { hint } : {})}
      error={error}
      required={required}
      ids={ids}
    >
      <Input
        id={ids.control}
        name={name}
        label={label}
        value={value}
        onChange={(next) => onChange?.(next)}
        onBlur={onBlur}
        language={language}
        rows={rows}
        maxRows={Math.max(rows, maxRows)}
        required={required === true}
        disabled={disabled}
        readOnly={readOnly}
        invalid={error !== undefined}
        describedBy={describedBy}
        beautify={(beautify ?? language === "json") && !disabled && !readOnly}
      />
    </FieldFrame>
  );
}

/** The code in a text box, monospaced, that grows with it: the box when no editor is given. */
function PlainCodeInput({
  id,
  name,
  value,
  onChange,
  onBlur,
  rows,
  maxRows,
  required,
  disabled,
  readOnly,
  invalid,
  describedBy,
}: CodeInputProps) {
  const growing = useGrowing(value, maxRows);
  return (
    <textarea
      ref={growing.area}
      id={id}
      name={name}
      value={value}
      rows={rows}
      required={required}
      disabled={disabled}
      readOnly={readOnly}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      className={`${control} h-auto resize-y py-1.5 font-mono text-code`}
      onInput={growing.fit}
      onChange={(event) => onChange(event.currentTarget.value)}
      onBlur={() => onBlur?.()}
    />
  );
}
