import { EXPRESSION_FUNCTIONS } from "@volvel/manifest";
import { Button, DateField, SegmentedControl } from "@volvel/ui";
import { CelField, useAnswer } from "./CelField.tsx";
import { useResultType } from "./FlowRows.tsx";
import { DurationField } from "./FlowStepFields.tsx";

/**
 * The Wait step's panel: for a time, or until a moment an expression gives. A moment can be picked
 * as a date and a time, which writes `timestamp('…')`; the picker reads the expression back only
 * when it is exactly that.
 */

/** The longest a wait may last, in seconds: 30 days. */
export const MAX_WAIT_SECONDS = 30 * 86400;

const LITERAL = /^timestamp\(\s*'(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z)'\s*\)$/;

/** The moment a fixed `timestamp('…')` gives, as an ISO instant, or nothing for any other expression. */
export function untilLiteral(expression: string | undefined): string | undefined {
  const match = LITERAL.exec((expression ?? "").trim());
  if (!match) return undefined;
  const date = new Date(match[1] as string);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** A picked moment as the expression that gives it. */
export const untilExpression = (instant: string) =>
  `timestamp('${new Date(instant).toISOString().replace(/\.000Z$/, "Z")}')`;

/** What is wrong or worth saying about a moment to wait until, or nothing. */
export function momentNote(
  instant: string | undefined,
  now = Date.now(),
): { text: string; tone: "danger" | "muted" } | undefined {
  if (!instant) return undefined;
  const at = new Date(instant).getTime();
  if (Number.isNaN(at)) return undefined;
  if (at <= now)
    return { text: "That moment has passed, so the flow will not wait.", tone: "muted" };
  if (at - now > MAX_WAIT_SECONDS * 1000)
    return {
      text: "That is more than 30 days away, the longest a wait may last. The step would fail.",
      tone: "danger",
    };
  return undefined;
}

const EXAMPLES = [
  "now + duration('2h')",
  EXPRESSION_FUNCTIONS.find((one) => one.name === "duration")?.example ?? "now + duration('24h')",
].filter((one, at, all) => all.indexOf(one) === at);

/** INPUT of a Wait step. */
export function WaitInput({
  node,
  onChange,
}: {
  node: Record<string, unknown>;
  onChange: (change: Record<string, unknown>) => void;
}) {
  const until = typeof node.until === "string" ? node.until : undefined;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <SegmentedControl
        label="How long it waits"
        value={until === undefined ? "time" : "until"}
        options={[
          { value: "time", label: "For a time" },
          { value: "until", label: "Until a date" },
        ]}
        onChange={(mode) =>
          onChange(
            mode === "until"
              ? { seconds: undefined, until: until ?? "" }
              : { until: undefined, seconds: (node.seconds as number | undefined) ?? 3600 },
          )
        }
      />
      {until === undefined ? (
        <DurationField
          name="seconds"
          label="How long to wait"
          value={(node.seconds as number | undefined) ?? 1}
          hint="Up to 30 days. No worker is held while it waits."
          onChange={(seconds) => onChange({ seconds: seconds ?? 1 })}
        />
      ) : (
        <UntilFields until={until} onChange={(next) => onChange({ until: next })} />
      )}
    </div>
  );
}

function UntilFields({ until, onChange }: { until: string; onChange: (until: string) => void }) {
  const fixed = untilLiteral(until);
  const type = useResultType(until, "until");
  const answer = useAnswer(fixed ? "" : until, undefined);
  const wrongKind =
    type && type.kind !== "any" && type.kind !== "string" && type.kind !== "timestamp";
  const worked =
    answer && "value" in answer && typeof answer.value === "string" ? answer.value : undefined;
  const note = momentNote(fixed ?? worked);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <DateField
        name="until-date"
        label="Select a date and time"
        withTime
        timeZone="UTC"
        required={false}
        value={fixed ?? ""}
        hint={
          fixed || until.trim() === ""
            ? "Or write an expression below."
            : "The expression below is not one fixed moment. Picking one here replaces it."
        }
        onChange={(instant) => {
          if (instant) onChange(untilExpression(instant));
        }}
      />
      <div className="flex min-w-0 flex-col gap-1">
        <CelField
          name="until"
          field="until"
          label="Wait until"
          required
          value={until}
          placeholder="A date and time"
          hint="An expression that gives a date and time, or text that is one, such as a field of the start."
          onChange={onChange}
        />
        {wrongKind ? (
          <p className="m-0 break-words text-meta text-danger" role="status">
            This gives {type.kind === "double" ? "a number" : `a ${type.kind}`}; a wait needs a date
            and time, or text that is one.
          </p>
        ) : null}
        {note ? (
          <p
            className={`m-0 break-words text-meta ${note.tone === "danger" ? "text-danger" : "text-ink-muted"}`}
            role="status"
          >
            {note.text}
          </p>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="text-meta text-ink-muted">For example</span>
        {EXAMPLES.map((example) => (
          <Button key={example} size="small" variant="quiet" onClick={() => onChange(example)}>
            <code className="font-mono text-code-sm">{example}</code>
          </Button>
        ))}
      </div>
    </div>
  );
}
