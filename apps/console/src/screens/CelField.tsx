import {
  beautifyExpression,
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
  ListFilter,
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
  type KeyboardEvent,
  type ReactNode,
  useCallback,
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
import { BeautifyButton, beautifyRefusal } from "../kit/Beautify.tsx";
import { type Chip, chipsOf } from "../kit/celChips.ts";
import { chipNote, kindWords, sortsByKind } from "../kit/celPick.ts";
import { CelEditor, type CelEditorHandle } from "./CelEditor.tsx";
import { CelOpenEditor } from "./CelOpenEditor.tsx";
import { CelPicker } from "./CelPicker.tsx";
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

/** The checker's codes for an expression it could not read at all, as against read and found wrong. */
const UNREAD_CODES = new Set(["syntax", "too_long", "too_complex"]);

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
 * A field that holds a CEL expression: the one field every step's settings are made of (#220).
 *
 * - At rest it draws chips (`trigger · sku`), each with what it held in the last run or the saved
 *   sample (`= "AMX-250"`), or its type when nothing did. An expression that is not a path is code.
 * - A click, Enter, or any letter typed while the chips have the focus opens a code editor in place
 *   that knows what the step can use, puts what fits first in its completion, and underlines what
 *   is wrong. Escape, or leaving it, goes back to the chips.
 * - Pick, inside the field, opens the typed picker (`CelPicker`): what fits the kind the field
 *   takes, and what does not, greyed with why. Choosing replaces the value, or, while the editor is
 *   open, is written at its cursor.
 * - ↗ ("Open editor") is the large view, which never needs the picker.
 *
 * Under it, what is wrong in plain words, and what the expression gives against the last test
 * run, or with no run, what kind of value it is. No fix is offered as a button.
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
  const [picking, setPicking] = useState(false);
  const [opened, setOpened] = useState(false);
  // The large view stays until its motion is done.
  const [closing, setClosing] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const pickButton = useRef<HTMLButtonElement>(null);
  const editor = useRef<CelEditorHandle | null>(null);
  // The picker was opened from the open editor: what is chosen is written at its cursor.
  const pickingInEditor = useRef(false);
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
  const checked = useMemo(() => {
    if (known) return checkExpression(value, source.scope, check);
    // Before the types are read, what cannot be read at all is still said, in plain words.
    const unread = checkExpression(value, source.scope).diagnostics.filter((one) =>
      UNREAD_CODES.has(one.code),
    );
    return unread.length > 0 ? { diagnostics: unread, type: undefined } : undefined;
  }, [known, value, source.scope, check]);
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
  // A letter typed on the chips is the first letter of an edit: the editor opens with it at the end.
  const typeToEdit = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key.length !== 1 || event.key === " ") return;
    if (event.ctrlKey || event.metaKey || event.altKey || disabled) return;
    event.preventDefault();
    onChange(`${value}${event.key}`);
    setEditing(true);
  };
  const startPicking = () => {
    if (disabled) return;
    pickingInEditor.current = editing;
    setPicking(true);
  };
  const closePicker = useCallback((escaped: boolean) => {
    setPicking(false);
    if (pickingInEditor.current) {
      pickingInEditor.current = false;
      setEditing(false);
    }
    if (escaped) requestAnimationFrame(() => pickButton.current?.focus());
  }, []);
  const pick = (text: string) => {
    setPicking(false);
    if (pickingInEditor.current && editor.current) {
      pickingInEditor.current = false;
      editor.current.insert(text);
      return;
    }
    pickingInEditor.current = false;
    onChange(text);
    setEditing(false);
    requestAnimationFrame(() => chip.current?.focus());
  };
  const openLarge = () => {
    setClosing(false);
    setOpened(true);
  };
  const chipOf = useCallback(
    (path: string, lit?: boolean) => {
      const [one] = chipsOf(path);
      return one ? (
        <ChipView
          lit={lit === true}
          chip={one}
          wrong={false}
          kind={stepKinds.get(one.kind === "path" ? one.root : "")}
        />
      ) : (
        <span className="font-mono">{path}</span>
      );
    },
    [stepKinds],
  );
  const noteOf = (one: Chip) => {
    if (one.kind !== "path") return "";
    const type = known ? checkExpression(one.source, source.scope).type : undefined;
    return chipNote(one.source, type, samples);
  };
  const lone = chips.length === 1 && chips[0]?.kind === "path";
  // Monaco is fetched as the chips are reached, so that opening is quick.
  const warm = () => {
    if (!plainEditorOnly()) loadMonaco().catch(() => {});
  };

  return (
    <div
      className="flex min-w-0 flex-col gap-1"
      data-field={field ?? name}
      data-empty={value.trim() === "" ? "" : undefined}
    >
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
      </div>
      {about ? (
        <p data-help="" className="m-0 break-words text-meta text-ink-muted">
          {about}
        </p>
      ) : null}
      <div
        ref={box}
        data-cel-box=""
        // The box is the field: the chips or the editor, then Pick and the large view, inside its border.
        className={`flex min-w-0 items-start rounded-control border bg-field ${editing ? "border-action ring-2 ring-ring" : wrong ? "border-danger" : warned ? "border-attention" : "border-line-control hover:border-line-strong"} has-[[data-cel-chips]:focus-visible]:outline-2 has-[[data-cel-chips]:focus-visible]:outline-offset-2 has-[[data-cel-chips]:focus-visible]:outline-focus ${disabled ? "opacity-60" : ""}`}
      >
        {editing ? (
          <div className="min-w-0 flex-1">
            <CelEditor
              value={value}
              onChange={onChange}
              label={label}
              name={name}
              source={source}
              check={known ? check : undefined}
              onCommit={stop}
              onCancel={stop}
              // Going to the picker is not leaving the field.
              onBlur={() => {
                if (!pickingInEditor.current) setEditing(false);
              }}
              describedBy={noteId}
              handle={editor}
              inset
            />
          </div>
        ) : (
          <button /* button-look: a field that opens a picker, drawn as a field */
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
            onKeyDown={typeToEdit}
            // The ring is drawn by the box around it, which holds Pick and ↗ too.
            style={{ outline: "none" }}
            onPointerEnter={warm}
            onFocus={warm}
            className="flex min-h-9 min-w-0 flex-1 flex-wrap items-center gap-1 rounded-control px-2 py-1 text-left text-code-sm text-ink max-sm:min-h-11"
          >
            {chips.length === 0 ? (
              <span className="text-ink-subtle">{placeholder ?? "Write an expression"}</span>
            ) : (
              chips.map((one, at) => {
                const note = noteOf(one);
                return (
                  <span
                    // biome-ignore lint/suspicious/noArrayIndexKey: the same value can be written twice
                    key={`${at}:${one.source}`}
                    className={`inline-flex min-w-0 max-w-full items-center gap-1.5 ${lone ? "flex-1 justify-between" : ""}`}
                  >
                    <ChipView
                      chip={one}
                      wrong={wrong !== undefined}
                      warned={warned !== undefined}
                      kind={stepKinds.get(one.kind === "path" ? one.root : "")}
                    />
                    {note ? (
                      <span
                        data-chip-note=""
                        className="min-w-0 truncate font-mono text-meta text-ink-muted"
                      >
                        {note}
                      </span>
                    ) : null}
                  </span>
                );
              })
            )}
          </button>
        )}
        <span className="flex shrink-0 items-center gap-0.5 p-0.5">
          {/* While it is edited, Beautify is with the field's tools, as it is in the large view (#216). */}
          {editing ? (
            <BeautifyButton
              refusal={beautifyRefusal(value, beautifyExpression(value), "expression")}
              onBeautify={() => editor.current?.beautify()}
            />
          ) : null}
          <button /* button-look: part of a field, which carries the outline */
            ref={pickButton}
            type="button"
            disabled={disabled}
            aria-label={`Select ${kindWords(sortsByKind(check.expect) ? check.expect : undefined).one} for ${label}`}
            aria-expanded={picking}
            title="Select"
            // Pressing it from the open editor keeps the editor's cursor, where the choice is written.
            onMouseDown={(event) => {
              if (editing) event.preventDefault();
            }}
            onClick={() => (picking ? closePicker(false) : startPicking())}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-control px-2 text-meta text-ink-muted hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 max-sm:h-10"
          >
            <ListFilter size={14} aria-hidden />
            Select
          </button>
          <button /* button-look: part of a field, which carries the outline */
            type="button"
            disabled={disabled}
            // In the flow editor's sheet on a phone, asking for the large view gives the sheet the whole height.
            data-wants-room=""
            aria-label={`Open editor for ${label}`}
            title="Open editor"
            onClick={openLarge}
            onPointerEnter={warm}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 max-sm:size-10"
          >
            <Maximize2 size={14} aria-hidden />
          </button>
        </span>
      </div>
      <CelPicker
        open={picking}
        label={label}
        expect={check.expect}
        source={source}
        scoped={shared?.contracts}
        anchor={box}
        chipOf={chipOf}
        onPick={pick}
        onWrite={() => {
          closePicker(false);
          openLarge();
        }}
        onClose={closePicker}
      />
      <div id={noteId} className="flex min-w-0 flex-col gap-1">
        {wrong ? (
          <p className="m-0 break-words text-meta text-danger" role="status">
            {wrong.message}
          </p>
        ) : null}
        {warned ? (
          <p className="m-0 break-words text-meta text-attention">{warned.message}</p>
        ) : null}
        {hint ? (
          <p data-help="" className="m-0 break-words text-meta text-ink-muted">
            {hint}
          </p>
        ) : null}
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
  lit = false,
}: {
  chip: Chip;
  wrong: boolean;
  warned?: boolean;
  kind: string | undefined;
  /** Its kind's colour shows: the picker's active row, which has the focus by `aria-activedescendant`. */
  lit?: boolean;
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
        {...kindScope(
          chipFamily(chip.root, () => kind),
          lit,
        )}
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
  // A map or list laid out over lines: its first entry, then how many more, quietly.
  if (chip.kind === "more") return <span className="text-meta text-ink-subtle">{chip.source}</span>;
  return <span className={`min-w-0 break-words font-mono ${mark}`}>{chip.source}</span>;
}
