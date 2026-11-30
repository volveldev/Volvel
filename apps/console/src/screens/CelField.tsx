import {
  type CheckOptions,
  checkExpression,
  type FlowScope,
  type ScopeKind,
} from "@volvel/manifest";
import {
  Braces,
  Clock,
  Equal,
  GitBranch,
  GitMerge,
  type LucideIcon,
  Maximize2,
  Play,
  Repeat,
  Send,
  UserCheck,
  Workflow,
  XCircle,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { api } from "../api.ts";
import { failureText } from "../ask.tsx";
import type { CelSource } from "../editor/celCompletion.ts";
import { plainEditorOnly } from "../editor/plain.ts";
import { loadMonaco } from "../editor/useMonaco.ts";
import { type Chip, chipsOf } from "../kit/celChips.ts";
import { CelEditor } from "./CelEditor.tsx";
import { CelOpenEditor } from "./CelOpenEditor.tsx";
import { type Answer, Preview } from "./CelPreview.tsx";
import { chipFamily, KIND_MOTION, kindScope } from "./flow/kindFamily.ts";

export { type Answer, shortJson } from "./CelPreview.tsx";

import { useFlowScope, withItem } from "./FlowScope.tsx";

/** How long after the last key the value is asked for. */
export const PREVIEW_DELAY_MS = 400;

/**
 * Where a flow editor's expressions are worked out: against a test run, or
 * the newest run of the flow. `version` changes when that run does.
 */
export interface PreviewSource {
  root: string;
  flowRun?: string | undefined;
  flow?: string | undefined;
  version: string;
}
export const ExpressionPreview = createContext<PreviewSource | null>(null);

/** The value of an expression against the editor's last test run, as the run would have, a moment after typing stops. */
export function useAnswer(expression: string, items: string | undefined): Answer | undefined {
  const source = useContext(ExpressionPreview);
  const [answer, setAnswer] = useState<Answer>();
  const asked = useRef(0);
  const text = expression.trim();

  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again when the run it is worked out against changes, not the object around it
  useEffect(() => {
    if (!source || text === "" || (!source.flowRun && !source.flow)) {
      setAnswer(undefined);
      return;
    }
    const mine = ++asked.current;
    const timer = setTimeout(async () => {
      const query = new URLSearchParams({ expression: text });
      if (source.flowRun) query.set("flowRun", source.flowRun);
      else if (source.flow) query.set("flow", source.flow);
      if (items?.trim()) query.set("items", items.trim());
      try {
        const said = await api.get<Answer>(`${source.root}/expressions/value?${query}`);
        // Only the answer to the latest question is shown.
        if (mine === asked.current) setAnswer(said);
      } catch (error) {
        if (mine === asked.current) setAnswer({ error: failureText(error), flowRun: null });
      }
    }, PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [source?.root, source?.flowRun, source?.flow, source?.version, text, items]);
  return answer;
}

const KIND_ICONS: Record<string, LucideIcon> = {
  trigger: Play,
  script: Braces,
  set: Equal,
  branch: GitBranch,
  foreach: Repeat,
  delay: Clock,
  approval: UserCheck,
  respond: Send,
  subflow: Workflow,
  join: GitMerge,
  fail: XCircle,
};

/** Where no flow is being edited (a start's form in another screen): the fixed names, all untyped. */
const scopeless = (field: string | undefined): FlowScope => ({
  roots:
    field === "trigger/filter"
      ? { event: { type: { kind: "any" }, presence: "certain" } }
      : {
          trigger: { type: { kind: "any" }, presence: "certain" },
          steps: { type: { kind: "any" }, presence: "certain" },
          now: { type: { kind: "timestamp" }, presence: "certain" },
        },
  absent: [],
});

/**
 * A field that holds a CEL expression. At rest it draws chips (`trigger · quantity`); a click,
 * or Enter, opens a code editor in place that knows what the step can use, with each name's type
 * and a sample, and underlines what is wrong. "Open editor" is the large view. Under it, what the
 * expression gives against the last test run, and with no run, what kind of value it is.
 *
 * Where Monaco cannot load, the editor is a plain text box that still saves.
 */
export function CelField({
  name,
  label,
  value,
  onChange,
  hint,
  placeholder,
  field,
  expect,
  condition,
  items,
  disabled,
  preview = true,
  prefer,
  about,
  meta,
  mono,
}: {
  /** What `goToProblem` and the tests look the field up by. */
  name: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string | undefined;
  placeholder?: string | undefined;
  /** Where the expression sits in its step, as the manifest names it (`input`, `inputs/amount`, `cases/0/when`): what the scope is worked out for. */
  field?: string | undefined;
  /** The kind it must give: a branch's `when` and an event's filter, `bool`; a foreach's `items`, `list`. */
  expect?: ScopeKind | undefined;
  /** It must give true or false, as a branch's case must. Same as `expect="bool"`. */
  condition?: boolean | undefined;
  /** A foreach's items: this expression sees the first of them as `item`. */
  items?: string | undefined;
  /** The step cannot work without it. */
  required?: boolean | undefined;
  disabled?: boolean | undefined;
  /** What it gives is worked out against the test run. Off for a start's filter, which sees `event` and nothing a run holds. */
  preview?: boolean | undefined;
  /** The name the field is for, when it is an input's: completion offers a field of that name first. */
  prefer?: string | undefined;
  /** What the field is for, under its label. */
  about?: string | undefined;
  /** Drawn after the label: what kind of value it is, and whether it is needed. */
  meta?: ReactNode;
  /** The label is a name in code. */
  mono?: boolean | undefined;
}) {
  const kind = expect ?? (condition ? "bool" : undefined);
  const { shared, scope } = useFlowScope(field);
  const [editing, setEditing] = useState(false);
  const [opened, setOpened] = useState(false);
  // The large view stays until its motion is done.
  const [closing, setClosing] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  const labelId = useId();
  const noteId = useId();
  const chipId = useId();
  // The same options the flow's Problems and the deploy check use for this place in the step
  // (the kind it must give, the map shape it is read against), so that the box underlines what is listed.
  const checkOf = shared?.checkOf;
  const node = shared?.node;
  const placed = useMemo(
    () => (checkOf && node && field ? checkOf(node, field) : {}),
    [checkOf, node, field],
  );
  const check: CheckOptions = useMemo(
    () => ({ ...placed, ...(kind ? { expect: kind } : {}) }),
    [placed, kind],
  );
  const answer = useAnswer(preview ? value : "", items);
  const samples = useMemo(() => withItem(shared?.samples, items), [shared?.samples, items]);
  const source: CelSource = useMemo(
    () => ({ scope: scope ?? scopeless(field), samples, prefer, preferKind: check.expect }),
    [scope, samples, field, prefer, check.expect],
  );
  // Types may still be coming: nothing is marked wrong from names the contracts have not given yet.
  const known = scope !== undefined && shared?.contracts === "ready";
  const checked = useMemo(
    () => (known ? checkExpression(value, source.scope, check) : undefined),
    [known, value, source.scope, check],
  );
  const wrong = checked?.diagnostics.find((one) => one.severity === "error");
  // What is only maybe wrong (an optional field, a start that does not send it) is said too, quieter, and never stops a deploy.
  const warned = wrong ? undefined : checked?.diagnostics.find((one) => one.severity === "warning");
  const chips = useMemo(() => chipsOf(value), [value]);
  const stepKinds = useMemo(
    () => new Map((shared?.steps ?? []).map((one) => [one.id, one.kind])),
    [shared?.steps],
  );

  // Back on the chips, the focus returns to them, as after any closed popup.
  useEffect(() => {
    if (!editing && back.current) {
      back.current = false;
      chip.current?.focus();
    }
  }, [editing]);
  const stop = () => {
    back.current = true;
    setEditing(false);
  };
  const open = () => {
    if (disabled) return;
    setEditing(true);
  };
  // Monaco is fetched as the chips are reached, so that opening is quick.
  const warm = () => {
    if (!plainEditorOnly()) loadMonaco().catch(() => {});
  };

  return (
    <div className="flex min-w-0 flex-col gap-1" data-field={field ?? name}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span
            id={labelId}
            className={
              mono ? "break-all font-mono text-code text-ink" : "text-body-sm font-medium text-ink"
            }
          >
            {label}
          </span>
          {meta}
        </span>
        <button
          type="button"
          disabled={disabled}
          // In the flow editor's sheet on a phone, asking for the large view gives the sheet the whole height.
          data-wants-room=""
          aria-label={`Open editor for ${label}`}
          title="Open editor"
          onClick={() => {
            setClosing(false);
            setOpened(true);
          }}
          onPointerEnter={warm}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
        >
          <Maximize2 size={14} aria-hidden />
        </button>
      </div>
      {about ? <p className="m-0 break-words text-meta text-ink-muted">{about}</p> : null}
      {editing ? (
        <CelEditor
          value={value}
          onChange={onChange}
          label={label}
          name={name}
          source={source}
          check={known ? check : undefined}
          onCommit={stop}
          onCancel={stop}
          onBlur={() => setEditing(false)}
          describedBy={noteId}
        />
      ) : (
        <button
          ref={chip}
          type="button"
          data-cel-chips=""
          name={name}
          disabled={disabled}
          id={chipId}
          // The label, then what the button shows (its own text), so the name holds the visible words.
          aria-labelledby={`${labelId} ${chipId}`}
          aria-describedby={noteId}
          aria-invalid={wrong ? true : undefined}
          onClick={open}
          onPointerEnter={warm}
          onFocus={warm}
          className={`flex min-h-9 w-full min-w-0 flex-wrap items-center gap-1 rounded-control border bg-field px-2 py-1 text-left text-code-sm text-ink hover:border-line-strong focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60 ${wrong ? "border-danger" : warned ? "border-attention" : "border-line-control"}`}
        >
          {chips.length === 0 ? (
            <span className="text-ink-subtle">{placeholder ?? "Write an expression"}</span>
          ) : (
            chips.map((one, at) => (
              <ChipView
                // biome-ignore lint/suspicious/noArrayIndexKey: the same value can be written twice
                key={`${at}:${one.source}`}
                chip={one}
                wrong={wrong !== undefined}
                warned={warned !== undefined}
                kind={stepKinds.get(one.kind === "path" ? one.root : "")}
              />
            ))
          )}
        </button>
      )}
      <div id={noteId} className="flex min-w-0 flex-col gap-1">
        {wrong ? (
          <p className="m-0 break-words text-meta text-danger" role="status">
            {wrong.message}
          </p>
        ) : null}
        {warned ? (
          <p className="m-0 break-words text-meta text-attention">{warned.message}</p>
        ) : null}
        {hint ? <p className="m-0 break-words text-meta text-ink-muted">{hint}</p> : null}
        <Preview
          answer={wrong ? undefined : answer}
          condition={check.expect === "bool"}
          type={checked?.type}
          empty={value.trim() === ""}
          scoped={shared?.contracts}
        />
      </div>
      {opened || closing ? (
        <CelOpenEditor
          open={opened}
          onClosed={() => setClosing(false)}
          label={label}
          name={name}
          value={value}
          onChange={onChange}
          source={source}
          expect={known ? check.expect : undefined}
          check={known ? check : undefined}
          items={items}
          answer={answer}
          onClose={() => {
            setOpened(false);
            setClosing(true);
          }}
        />
      ) : null}
    </div>
  );
}

function ChipView({
  chip,
  wrong,
  warned = false,
  kind,
}: {
  chip: Chip;
  wrong: boolean;
  warned?: boolean;
  kind: string | undefined;
}) {
  // One mark for every kind of chip: an error is red, a maybe is the attention colour, both wavy.
  const mark = wrong
    ? "underline decoration-danger decoration-wavy underline-offset-4"
    : warned
      ? "underline decoration-attention decoration-wavy underline-offset-4"
      : "";
  if (chip.kind === "path") {
    const Icon = kind ? (KIND_ICONS[kind] ?? Braces) : chip.root === "trigger" ? Play : undefined;
    // Where the value comes from is in its colour (the start's, or the step's kind) while the chip
    // is under the pointer, focused or in the chosen step's drawer; quiet otherwise (#218).
    return (
      <span
        {...kindScope(chipFamily(chip.root, () => kind))}
        className={`inline-flex min-w-0 max-w-full items-center gap-1 rounded-control bg-selected px-1.5 py-0.5 font-mono ${mark}`}
      >
        {Icon ? (
          <Icon size={14} aria-hidden className={`shrink-0 text-kind ${KIND_MOTION}`} />
        ) : null}
        <span className="min-w-0 break-words">
          <span className={`text-kind ${KIND_MOTION}`}>{chip.root}</span>
          {chip.parts.map((part) => ` · ${part}`).join("")}
        </span>
      </span>
    );
  }
  if (chip.kind === "key") {
    return <span className={`font-mono text-ink-muted ${mark}`}>{chip.name}</span>;
  }
  if (chip.kind === "text") return <span className={`break-words ${mark}`}>{chip.text}</span>;
  return <span className={`min-w-0 break-words font-mono ${mark}`}>{chip.source}</span>;
}
