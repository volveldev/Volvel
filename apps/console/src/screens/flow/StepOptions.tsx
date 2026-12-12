import { MAX_AT_ONCE } from "@volvel/manifest";
import { CheckboxField, Dialog, NumberField, Popover, SegmentedControl } from "@volvel/ui";
import { ChevronRight, Clock, Ellipsis, Repeat, X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useId, useState } from "react";
import { useWide, WIDE } from "../../kit/layout.tsx";
import {
  limitWords,
  type OptionsKind,
  optionsSummary,
  retriesWords,
  type ScriptLimits,
  type StepOptionsSettings,
} from "./stepOptionsWords.ts";

/**
 * A step's Options (board 8 rule 7, board 10): one quiet row that names only what differs from the
 * defaults, and the editor it opens, the same for every step that runs something. A script step
 * (the built-in steps are scripts) sets its retries and time limit; a For each also sets how many
 * items run at once and what a failed item does. The editor is a popover beside the row, and a
 * sheet from the bottom of a phone (POLISH-005), a dialog on a tablet.
 */

/** The most retries a step may set, as the engine allows. */
export const MAX_RETRIES = 10;
/** The longest time limit a step may set, in seconds: an hour. */
export const MAX_LIMIT_SECONDS = 3600;
/** The longest wait before a retry, in seconds. */
export const MAX_RETRY_DELAY = 3600;
/** The most items a For each runs at once. */
export { MAX_AT_ONCE };

/** How many at once, as the segments offer it; any other number is typed. */
const AT_ONCE = ["1", "2", "4", "8", "20"] as const;

export interface StepOptionsProps {
  kind: OptionsKind;
  /** The step's name: the editor is "Options · <name>". */
  name: string;
  /** The step's settings as the flow holds them. */
  node: StepOptionsSettings;
  /** The script's own retries and time limit, where the script is known. */
  script?: ScriptLimits | undefined;
  /** False for a For each that runs a flow: it has no script run to retry or time. */
  runsScript?: boolean;
  /** A change to the step, where `undefined` takes a setting away and the default holds again. */
  onChange: (change: Partial<StepOptionsSettings>) => void;
}

/** The script's own retries and time limit, from what the editor knows of it; nothing when either is unknown. */
export const scriptLimitsOf = (
  spec: { retries?: number; timeoutSeconds?: number } | undefined,
): ScriptLimits | undefined =>
  spec?.retries !== undefined && spec.timeoutSeconds !== undefined
    ? { retries: spec.retries, timeoutSeconds: spec.timeoutSeconds }
    : undefined;

const whole = (value: number | undefined): value is number =>
  value !== undefined && Number.isInteger(value);

/** What is wrong with a count of retries, said with its limit. */
export const retriesProblem = (limit: number | undefined): string | undefined =>
  limit === undefined || (whole(limit) && limit >= 0 && limit <= MAX_RETRIES)
    ? undefined
    : `From 0 to ${MAX_RETRIES} retries.`;

/** What is wrong with a time limit, said with its limit. */
export const limitProblem = (seconds: number | undefined): string | undefined =>
  seconds === undefined || (whole(seconds) && seconds >= 1 && seconds <= MAX_LIMIT_SECONDS)
    ? undefined
    : `From 1 to ${MAX_LIMIT_SECONDS} seconds (an hour).`;

const delayProblem = (seconds: number | undefined): string | undefined =>
  seconds === undefined || (whole(seconds) && seconds >= 0 && seconds <= MAX_RETRY_DELAY)
    ? undefined
    : `From 0 to ${MAX_RETRY_DELAY} seconds.`;

const atOnceProblem = (count: number | undefined): string | undefined =>
  count === undefined || (whole(count) && count >= 1 && count <= MAX_AT_ONCE)
    ? undefined
    : `From 1 to ${MAX_AT_ONCE}.`;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * A number box that says its limit while what is typed is past it, and hands the step only a
 * number within it: a flow is never saved with a value its schema refuses.
 */
function BoundedNumber({
  name,
  label,
  value,
  min,
  max,
  hint,
  problem,
  onChange,
}: {
  name: string;
  label: string;
  value: number | undefined;
  min: number;
  max: number;
  hint: string;
  problem: (value: number | undefined) => string | undefined;
  onChange: (value: number | undefined) => void;
}) {
  const [typed, setTyped] = useState<{ value: number | undefined } | undefined>(undefined);
  const shown = typed ? typed.value : value;
  const error = problem(shown);
  return (
    <NumberField
      name={name}
      label={label}
      value={shown}
      min={min}
      max={max}
      step={1}
      required={false}
      // The limit is said once: as the hint, or as the problem when what is typed is past it.
      {...(error ? { error } : { hint })}
      onChange={(next) => {
        if (problem(next)) {
          setTyped({ value: next });
          return;
        }
        setTyped(undefined);
        onChange(next);
      }}
    />
  );
}

const LABEL = "m-0 text-body-sm font-medium text-ink";

/** One row of the editor that opens beneath itself: Retries, Time limit. */
function OpenRow({
  label,
  icon,
  value,
  children,
}: {
  label: string;
  icon: ReactNode;
  value: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col border-line border-b last:border-b-0">
      <button /* button-look: a row that opens and closes what is under it */
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((was) => !was)}
        className="flex min-h-11 w-full min-w-0 items-center gap-3 px-3 py-2 text-left text-body-sm hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus focus-visible:-outline-offset-2"
      >
        <span className="w-20 shrink-0 text-ink-muted">{label}</span>
        <span className="flex min-w-0 flex-1 items-center gap-2 text-ink">
          <span aria-hidden="true" className="shrink-0 text-ink-subtle">
            {icon}
          </span>
          <span className="truncate">{value}</span>
        </span>
        <ChevronRight
          aria-hidden="true"
          size={14}
          className={`shrink-0 text-ink-subtle transition-transform motion-base ${open ? "rotate-90" : ""}`}
        />
      </button>
      {open ? (
        <div id={id} className="flex min-w-0 flex-col gap-3 px-3 pt-1 pb-3">
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** The editor of a step's Options: what it holds, in the design's order. */
export function StepOptionsEditor({
  kind,
  node,
  script,
  runsScript = true,
  onChange,
}: StepOptionsProps) {
  const failName = useId();
  const atOnce = node.concurrency;
  const listed = AT_ONCE.includes(String(atOnce ?? 1) as (typeof AT_ONCE)[number]);
  const [typing, setTyping] = useState(!listed);
  const retries = node.retries;
  const own = script ? retriesWords(script.retries) : "the script's own";
  const ownLimit = script ? limitWords(script.timeoutSeconds) : "the script's own";
  const perItem = kind === "foreach" ? " per item" : "";
  return (
    <div data-step-options-editor="" className="flex min-w-0 flex-col gap-4 text-ink">
      {kind === "foreach" ? (
        <>
          <div className="flex min-w-0 flex-col gap-2">
            <p aria-hidden="true" className={LABEL}>
              How many at once
            </p>
            {/* The segments share the editor's width, as the board draws them. */}
            <div className="min-w-0 [&>fieldset]:flex [&>fieldset]:w-full [&_label]:flex-1">
              <SegmentedControl
                label="How many at once"
                value={typing ? "other" : String(atOnce ?? 1)}
                options={[
                  ...AT_ONCE.map((value) => ({ value, label: value })),
                  { value: "other", label: "Other" },
                ]}
                onChange={(next) => {
                  if (next === "other") {
                    setTyping(true);
                    return;
                  }
                  setTyping(false);
                  const count = Number(next);
                  // One at a time is the default, and says nothing.
                  onChange({ concurrency: count === 1 ? undefined : count });
                }}
              />
            </div>
            {typing ? (
              <BoundedNumber
                name="concurrency"
                label="Items at once"
                value={atOnce}
                min={1}
                max={MAX_AT_ONCE}
                hint={`From 1 to ${MAX_AT_ONCE}.`}
                problem={atOnceProblem}
                onChange={(next) => onChange({ concurrency: next === 1 ? undefined : next })}
              />
            ) : null}
          </div>
          <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
            <legend className={`${LABEL} mb-2 p-0`}>When an item fails</legend>
            {(
              [
                {
                  value: "stop",
                  label: "Stop the step",
                  detail: "The step fails and takes its failure path",
                },
                {
                  value: "skip",
                  label: "Skip it and keep going",
                  detail: (
                    <>
                      Its entry in the list becomes{" "}
                      <code className="font-mono text-code-sm">{"{ error }"}</code>
                    </>
                  ),
                },
              ] as const
            ).map((option) => {
              const on = (node.continueOnError === true) === (option.value === "skip");
              return (
                <label
                  key={option.value}
                  className={`flex min-w-0 cursor-pointer items-start gap-2 rounded-control px-3 py-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus ${
                    on ? "bg-selected" : "hover:bg-hover"
                  }`}
                >
                  <input
                    type="radio"
                    name={failName}
                    value={option.value}
                    checked={on}
                    onChange={() =>
                      onChange({ continueOnError: option.value === "skip" ? true : undefined })
                    }
                    className="mt-0.5 size-4 shrink-0 accent-(--vx-action)"
                  />
                  <span className="flex min-w-0 flex-col">
                    <span className="text-body-sm text-ink">{option.label}</span>
                    <span className="text-meta text-ink-muted">{option.detail}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>
        </>
      ) : null}
      {runsScript ? (
        <div className="flex min-w-0 flex-col overflow-hidden rounded-panel border border-line">
          <OpenRow
            label="Retries"
            icon={<Repeat size={14} />}
            value={retries !== undefined ? capital(retriesWords(retries.limit)) : capital(own)}
          >
            <BoundedNumber
              name="retries"
              label="How many retries"
              value={retries?.limit}
              min={0}
              max={MAX_RETRIES}
              hint={`0 to ${MAX_RETRIES}. Empty: the script's own.`}
              problem={retriesProblem}
              onChange={(limit) =>
                onChange({
                  retries: limit === undefined ? undefined : { ...retries, limit },
                })
              }
            />
            {retries !== undefined && retries.limit > 0 ? (
              <>
                <BoundedNumber
                  name="retryDelay"
                  label="Wait before a retry, in seconds"
                  value={retries.delaySeconds}
                  min={0}
                  max={MAX_RETRY_DELAY}
                  hint={`0 to ${MAX_RETRY_DELAY}. Empty: the script's own.`}
                  problem={delayProblem}
                  onChange={(delaySeconds) => {
                    const { delaySeconds: _was, ...rest } = retries;
                    onChange({
                      retries: delaySeconds === undefined ? rest : { ...rest, delaySeconds },
                    });
                  }}
                />
                <CheckboxField
                  name="retryBackoff"
                  label="Double the wait each time"
                  checked={retries.backoff === true}
                  onChange={(checked) => {
                    const { backoff: _was, ...rest } = retries;
                    onChange({ retries: checked ? { ...rest, backoff: true } : rest });
                  }}
                />
              </>
            ) : null}
          </OpenRow>
          <OpenRow
            label="Time limit"
            icon={<Clock size={14} />}
            value={
              node.timeoutSeconds !== undefined
                ? `${limitWords(node.timeoutSeconds)}${perItem}`
                : `${capital(ownLimit)}${perItem}`
            }
          >
            <BoundedNumber
              name="timeoutSeconds"
              label={
                kind === "foreach" ? "Time limit per item, in seconds" : "Time limit, in seconds"
              }
              value={node.timeoutSeconds}
              min={1}
              max={MAX_LIMIT_SECONDS}
              hint={`1 to ${MAX_LIMIT_SECONDS}. Empty: the script's own.`}
              problem={limitProblem}
              onChange={(timeoutSeconds) => onChange({ timeoutSeconds })}
            />
          </OpenRow>
        </div>
      ) : null}
      {runsScript && retries !== undefined && retries.limit > 0 ? (
        <p className="m-0 text-meta text-attention">
          A retried step may repeat what it did, such as sending an email twice.
        </p>
      ) : null}
      <p className="m-0 text-meta text-ink-muted">
        The Options row names only what differs from these defaults.
      </p>
    </div>
  );
}

/**
 * The Options row of a step's panel, and the editor it opens. At rest it says the defaults, or
 * only what differs from them. Esc closes the editor back to the row.
 */
export function StepOptionsRow(props: StepOptionsProps) {
  const { kind, name, node, script, runsScript = true } = props;
  // Beside a docked panel it is a popover; where the panel is itself a sheet, a dialog of its own:
  // a sheet from the bottom of a phone, and a panel in the middle of a tablet.
  const phone = !useWide(WIDE.panel);
  const [open, setOpen] = useState(false);
  const summary = optionsSummary(kind, node, script, runsScript);
  const title = `Options · ${name}`;
  // The editor is above the step's panel: Escape in it closes the editor, and not the panel too.
  const keepEscape = (event: KeyboardEvent) => {
    if (open && event.key === "Escape") event.stopPropagation();
  };
  const row = (
    <button
      type="button"
      data-step-options=""
      aria-haspopup="dialog"
      aria-expanded={open}
      title={summary}
      // panel-allowed: a row of the drawer that opens its Options, drawn as the boards draw a row.
      className="flex min-h-11 w-full min-w-0 items-center gap-3 rounded-panel border border-line-control bg-surface px-3 py-2 text-left text-body-sm hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
      {...(phone ? { onClick: () => setOpen(true) } : {})}
    >
      <span className="shrink-0 text-ink-muted">Options</span>
      <span className="flex min-w-0 flex-1 items-center justify-end gap-2 sm:justify-start">
        <Ellipsis aria-hidden="true" size={14} className="shrink-0 text-ink-subtle" />
        <span className="truncate text-ink">{summary}</span>
      </span>
      <ChevronRight aria-hidden="true" size={14} className="shrink-0 text-ink-subtle" />
    </button>
  );
  const editor = <StepOptionsEditor {...props} />;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only keeps an Escape meant for the editor from reaching the panel
    <div className="min-w-0" onKeyDown={keepEscape}>
      {phone ? (
        <>
          {row}
          <Dialog open={open} onClose={() => setOpen(false)} title={title} size="sheet">
            {editor}
          </Dialog>
        </>
      ) : (
        <Popover
          trigger={row}
          title={title}
          titleHidden
          side="left"
          align="end"
          open={open}
          onOpenChange={setOpen}
        >
          <div className="flex w-[22rem] max-w-full min-w-0 flex-col gap-3">
            <div className="-mx-3 -mt-3 flex items-center justify-between gap-2 border-line border-b py-1.5 pr-1.5 pl-3">
              <p aria-hidden="true" className="m-0 truncate text-body-sm font-semibold text-ink">
                {title}
              </p>
              <button
                type="button"
                aria-label="Close the options"
                onClick={() => setOpen(false)}
                className="border border-line-control flex size-8 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-focus"
              >
                <X aria-hidden="true" size={16} />
              </button>
            </div>
            {editor}
          </div>
        </Popover>
      )}
    </div>
  );
}
