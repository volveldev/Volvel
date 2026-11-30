import type { ScopeType } from "@volvel/manifest";
import { describeType } from "../kit/celScope.ts";

/** How much of a value is shown under its field. */
const SHOWN = 160;

export interface Answer {
  value?: unknown;
  error?: string;
  note?: string;
  flowRun: { id: string } | null;
}

/** A value as one short line of JSON. */
export function shortJson(value: unknown): string {
  const text = JSON.stringify(value) ?? "null";
  return text.length > SHOWN ? `${text.slice(0, SHOWN - 1)}…` : text;
}

/** The words for a type under a field: "a number". */
export function typeWords(type: ScopeType | undefined): string {
  if (!type || type.kind === "any") return "";
  const words = describeType(type);
  return type.kind === "double" ||
    type.kind === "list" ||
    type.kind === "object" ||
    type.kind === "timestamp"
    ? `${/^[aeiou]/.test(words) ? "an" : "a"} ${words}`
    : words;
}

/** What the expression gives: the value against the run, or what kind of value it is, or why neither is known. */
export function Preview({
  answer,
  condition,
  type,
  empty,
  scoped,
}: {
  answer: Answer | undefined;
  condition: boolean;
  type?: ScopeType | undefined;
  empty?: boolean;
  scoped?: "loading" | "ready" | "failed" | undefined;
}) {
  const line = "m-0 min-w-0 break-words font-mono text-code-sm";
  if (answer?.error) {
    return (
      <p className={`${line} text-danger`} role="status">
        {answer.error}
      </p>
    );
  }
  if (answer && "value" in answer) {
    const notBoolean = condition && typeof answer.value !== "boolean";
    return (
      <p className={`${line} ${notBoolean ? "text-danger" : "text-ink-muted"}`} role="status">
        <span className="font-sans text-ink-subtle">Gives </span>
        {shortJson(answer.value)}
        {notBoolean ? <span className="font-sans"> — a case must give true or false.</span> : null}
        {answer.note ? <span className="font-sans text-ink-subtle"> {answer.note}</span> : null}
      </p>
    );
  }
  const words = typeWords(type);
  const meta = "m-0 text-meta text-ink-subtle";
  if (!empty && words) {
    return (
      <p className={meta} role="status">
        Gives {words}.{answer?.note ? ` ${answer.note}` : ""}
      </p>
    );
  }
  if (answer?.note) {
    return (
      <p className={meta} role="status">
        {answer.note}
      </p>
    );
  }
  if (!empty && scoped === "failed") {
    return (
      <p className={meta} role="status">
        Types could not be read, so this is not checked. Saving still works.
      </p>
    );
  }
  return null;
}
