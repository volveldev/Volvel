import { beautifyJson } from "@volvel/manifest";
import type { CodeInputProps } from "@volvel/ui";
import { useEffect, useId, useRef } from "react";
import { CodeEditor, type CodeEditorHandle } from "../editor/CodeEditor.tsx";
import { BeautifyButton, beautifyRefusal } from "./Beautify.tsx";

const EXTENSION: Record<CodeInputProps["language"], string> = {
  json: "json",
  yaml: "yaml",
  xml: "xml",
  pem: "pem",
};

/**
 * The console's box for a code field (`CodeField` in `@volvel/ui`): the code editor, as tall as
 * the code, with colors and the language's errors in it. JSON has "Beautify" under it, and
 * Shift+Alt+F in it: one step that Undo takes back.
 */
export function ConsoleCodeInput({
  id,
  name,
  label,
  value,
  onChange,
  onBlur,
  language,
  rows,
  maxRows,
  required,
  disabled,
  readOnly,
  invalid,
  describedBy,
  beautify,
}: CodeInputProps) {
  const handle = useRef<CodeEditorHandle | null>(null);
  const path = `field/${useId().replace(/[^a-z0-9]/gi, "")}.${EXTENSION[language]}`;
  const laid = beautify ? beautifyJson(value) : undefined;
  const refusal = laid ? beautifyRefusal(value, laid, "JSON") : undefined;
  // The label points at the editor, which is not a form element: pressed, it gives it the focus,
  // as a label does for a text box.
  useEffect(() => {
    const label = document.querySelector(`label[for="${CSS.escape(id)}"]`);
    if (!label) return;
    const focus = (event: Event) => {
      if (document.getElementById(id) instanceof HTMLTextAreaElement) return;
      event.preventDefault();
      handle.current?.focus();
    };
    label.addEventListener("click", focus);
    return () => label.removeEventListener("click", focus);
  }, [id]);
  const lay = () => {
    if (!laid?.ok || refusal) return;
    if (handle.current) handle.current.apply(laid.text);
    else onChange(laid.text);
  };
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <CodeEditor
        label={label}
        path={path}
        // Monaco has no language for a certificate: its text is shown as it is, monospaced.
        language={language === "pem" ? "plaintext" : language}
        value={value}
        onChange={onChange}
        onBlur={onBlur}
        readOnly={readOnly}
        disabled={disabled}
        fit={{ rows, maxRows }}
        // A form is read down the page, at any width: long lines wrap rather than scroll sideways.
        wrap
        control={{ id, name, describedBy, required, invalid }}
        handle={handle}
        onBeautify={beautify ? lay : undefined}
      />
      {beautify ? (
        <div className="flex justify-end">
          <BeautifyButton refusal={refusal} onBeautify={lay} />
        </div>
      ) : null}
    </div>
  );
}
