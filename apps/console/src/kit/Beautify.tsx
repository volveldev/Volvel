import { type Beautified, beautifyJson } from "@volvel/manifest";
import { Button } from "@volvel/ui";
import { WandSparkles } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useRef } from "react";
import { keysOf } from "./keys.ts";

/** Shift+Alt+F, as Monaco has it, read by the key's place so a Mac's Option does not change it. */
export const isBeautifyKey = (event: KeyboardEvent | globalThis.KeyboardEvent) =>
  event.shiftKey && event.altKey && !event.metaKey && !event.ctrlKey && event.code === "KeyF";

/** Why "Beautify" cannot be pressed for this text, or nothing when it can. */
export function beautifyRefusal(
  text: string,
  result: Beautified,
  what: "expression" | "JSON",
): string | undefined {
  if (!result.ok) return `Fix the ${what} first: ${result.reason}`;
  if (text.trim() === "") return `Nothing to beautify: the ${what} is empty.`;
  if (result.text === text) return "Nothing to change: it is laid out already.";
  return undefined;
}

/**
 * "Beautify": lays out the maps and lists of an expression, or the JSON of a schema, one entry
 * per line. The one button every expression and JSON editor has; off, with the reason said, when
 * the text does not parse or has nothing to change. Shift+Alt+F does the same in the editor.
 */
export function BeautifyButton({
  refusal,
  onBeautify,
}: {
  /** Why it cannot be pressed now (from `beautifyRefusal`). */
  refusal: string | undefined;
  onBeautify: () => void;
}) {
  return (
    <Button
      size="small"
      variant="quiet"
      disabled={refusal !== undefined}
      tooltip={refusal ?? "Lay out its maps and lists one entry per line"}
      keys={keysOf("beautify")}
      // Pressed, the focus would go back to the editor; kept off the editor's blur.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onBeautify}
    >
      <WandSparkles aria-hidden="true" size={14} />
      Beautify
    </Button>
  );
}

/**
 * Writes `text` over all of a text box as if typed, so that the browser's undo takes it back in
 * one step. Where the browser cannot, `fallback` is given the text instead.
 */
function typeOver(area: HTMLTextAreaElement, text: string, fallback: (text: string) => void) {
  area.focus();
  area.select();
  let typed = false;
  try {
    typed = document.execCommand("insertText", false, text);
  } catch {
    typed = false;
  }
  if (!typed || area.value !== text) fallback(text);
}

/**
 * A JSON text box (the `TextAreaField` given as `children`) with "Beautify" under it, and
 * Shift+Alt+F in it. Undo takes the beautifying back.
 */
export function BeautifyJson({
  value,
  onChange,
  disabled = false,
  children,
}: {
  value: string;
  onChange: (text: string) => void;
  disabled?: boolean | undefined;
  children: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const result = beautifyJson(value);
  const refusal = beautifyRefusal(value, result, "JSON");
  const beautify = () => {
    if (disabled || !result.ok || refusal) return;
    const area = host.current?.querySelector("textarea");
    if (area) typeOver(area, result.text, onChange);
    else onChange(result.text);
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Shift+Alt+F is the text box's, caught as it bubbles
    <div
      ref={host}
      className="flex min-w-0 flex-col gap-1"
      onKeyDown={(event) => {
        if (!isBeautifyKey(event) || !(event.target instanceof HTMLTextAreaElement)) return;
        event.preventDefault();
        beautify();
      }}
    >
      {children}
      {disabled ? null : (
        <div className="flex justify-end">
          <BeautifyButton refusal={refusal} onBeautify={beautify} />
        </div>
      )}
    </div>
  );
}
