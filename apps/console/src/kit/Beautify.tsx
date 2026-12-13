import type { Beautified } from "@volvel/manifest";
import { Button } from "@volvel/ui";
import { WandSparkles } from "lucide-react";
import type { KeyboardEvent } from "react";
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
