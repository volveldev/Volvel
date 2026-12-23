import {
  Button,
  Dialog,
  iconClassesOf,
  Popover,
  TextField,
  useKeys,
  useSortable,
} from "@volvel/ui";
import { GripVertical, Plus, X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { OTHERWISE } from "../../flowCanvas.ts";
import { useLater } from "../../kit/later.ts";
import { useWide, WIDE } from "../../kit/layout.tsx";
import { caseParts, ordinal } from "../CaseSentence.ts";
import { CaseSentenceEditor } from "../CaseSentenceEditor.tsx";
import { FlowScopeContext } from "../FlowScope.tsx";
import { KIND_MOTION, kindFamily, kindScope } from "./kindFamily.ts";
import { SentenceView } from "./StepDrawer.tsx";

/**
 * A branch's cases in its drawer (board 11, "route: cases and ways out"): one row per case, tried
 * in order, each with a drag handle, its name, its sentence and its place ("1st"); "+ Case"; and
 * `otherwise`, the way out when no case holds. A case is edited in a popover by its row, or a
 * sheet from the bottom of a phone (POLISH-005). Rows move by their handle or by Alt+↑/↓ on the
 * row (the shared `useSortable`). Where each case goes is the drawer's THEN, one row per way out.
 */

export interface Case {
  name: string;
  when: string;
}

/** How long an editor takes to leave (`motion-base`), before the case it edited is removed. */
const LEAVE_MS = 200;

/** `base_1`, `base_2`… the first not already a name in `items`. */
export function freeName(base: string, items: { name: string }[]): string {
  let n = items.length + 1;
  while (items.some((one) => one.name === `${base}_${n}`)) n++;
  return `${base}_${n}`;
}

/** Why a case cannot be called `text`, or undefined when it can. */
export function caseNameRefusal(text: string, taken: readonly string[]): string | undefined {
  if (!text.trim()) return "A case needs a name.";
  if (text === OTHERWISE)
    return `"${OTHERWISE}" is the way out when no case holds, so a case cannot be called that. Choose another name.`;
  if (taken.includes(text)) return `The name "${text}" is already used. Each case needs its own.`;
  return undefined;
}

/** A case's name, changed when Enter is pressed or the field is left, not while it is typed. */
function CaseName({
  index,
  name,
  taken,
  onRename,
}: {
  index: number;
  name: string;
  /** The names the other cases have. */
  taken: string[];
  onRename: (name: string) => void;
}) {
  const [text, setText] = useState(name);
  const [error, setError] = useState<string>();
  // A name changed from outside, by undo, is the one shown.
  useEffect(() => {
    setText(name);
    setError(undefined);
  }, [name]);
  const commit = () => {
    if (text === name) return setError(undefined);
    const why = caseNameRefusal(text, taken);
    setError(why);
    if (!why) onRename(text);
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        commit();
      }}
      onBlur={commit}
    >
      <TextField
        name={`case-${index}`}
        label="Name"
        value={text}
        error={error}
        hint="Press Enter to rename it. Its connection follows."
        onChange={setText}
      />
    </form>
  );
}

/** The case's dot: the colour of the kind of step it leads to, quiet at rest. */
function WayDot({ type }: { type: string | undefined }) {
  return (
    <span
      aria-hidden="true"
      {...kindScope(kindFamily(type))}
      className={`size-2 shrink-0 rounded-full bg-kind ${KIND_MOTION}`}
    />
  );
}

export function CasesEditor({
  cases,
  onChange,
  took = null,
  targetOf,
}: {
  cases: Case[];
  /** The case the test run left this step by (`otherwise` included), or null when it has not run. */
  took?: string | null;
  /** With `renamed` when a case's name changed, so its connection follows it. */
  onChange: (cases: Case[], renamed?: { from: string; to: string }) => void;
  /** The kind of step a case (`case:<name>`) leads to, for its dot. */
  targetOf?: ((handle: string) => string | undefined) | undefined;
}) {
  // A case has no identity but its place while its name is typed: this stays with it as it
  // moves, so a rename keeps its row and its open editor.
  const keys = useKeys(cases.length);
  const [open, setOpen] = useState<string | null>(null);
  /** A case just added: its editor opens once its row is drawn, so it is seen to open. */
  const [opening, setOpening] = useState<number | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const { onFrame } = useLater();
  /** Takes out a case whose editor is still seen to close. The list can go first: it is taken out then. */
  const removing = useRef<() => void>(undefined);
  useEffect(() => () => removing.current?.(), []);
  const shared = useContext(FlowScopeContext);
  const kindOf = (step: string) => shared?.steps.find((one) => one.id === step)?.kind;
  const sort = useSortable({
    ids: keys.keys,
    nameOf: (key) => `the case ${cases[keys.keys.indexOf(key)]?.name ?? ""}`,
    onReorder: (ids, moved) => {
      const order = ids.map((key) => cases[keys.keys.indexOf(key)] as Case);
      keys.move(keys.keys.indexOf(moved), ids.indexOf(moved));
      onChange(order);
    },
  });
  useEffect(() => {
    if (opening === null) return;
    const key = keys.keys[opening];
    if (!key) return;
    const frame = requestAnimationFrame(() => {
      setOpening(null);
      setOpen(key);
    });
    return () => cancelAnimationFrame(frame);
  }, [opening, keys.keys]);
  const draggable = cases.length > 1;
  const ran = took === null ? undefined : took;
  return (
    <div className="flex min-w-0 flex-col divide-y divide-line rounded-panel border border-line">
      {cases.length > 0 ? (
        <ul
          ref={sort.list}
          aria-label="Cases, tried in order"
          className="m-0 flex list-none flex-col divide-y divide-line p-0"
        >
          {cases.map((one, index) => {
            const said = caseParts(one.when);
            const key = keys.keys[index] as string;
            return (
              <li
                key={key}
                {...sort.row(key)}
                onKeyDown={(event) => {
                  if (draggable) sort.rowKeyDown(event, key);
                }}
                className="group flex min-w-0 items-stretch bg-surface first:rounded-t-panel"
              >
                {draggable ? (
                  <button
                    type="button"
                    {...sort.handle(key)}
                    // For the pointer: the row itself is the keyboard's, and Alt+↑/↓ on it moves it.
                    aria-hidden="true"
                    tabIndex={-1}
                    className="grid w-6 shrink-0 cursor-grab place-items-center text-ink-subtle hover:text-ink"
                  >
                    <GripVertical aria-hidden="true" size={14} />
                  </button>
                ) : (
                  <span className="w-3 shrink-0" />
                )}
                <CaseEditorOpener
                  open={open === key}
                  onOpen={(now) => setOpen(now ? key : null)}
                  title={`Case · ${one.name}`}
                  row={
                    <>
                      <span className="flex min-w-0 items-center gap-2">
                        <WayDot type={targetOf?.(`case:${one.name}`)} />
                        <span className="min-w-0 flex-1 break-all font-mono text-code text-ink">
                          {one.name}
                        </span>
                        <span className="shrink-0 text-meta text-ink-muted">
                          {ordinal(index + 1)}
                        </span>
                      </span>
                      <span className="block min-w-0 break-words pl-4 text-body-sm text-ink-muted">
                        {said.length > 0 ? (
                          <>
                            when <SentenceView parts={said} kindOf={kindOf} />
                          </>
                        ) : (
                          <span className="text-attention">No condition yet.</span>
                        )}
                      </span>
                      {ran === one.name ? (
                        <span className="block pl-4 text-meta text-success">
                          Went this way in the test run.
                        </span>
                      ) : null}
                      {draggable ? (
                        <span className="sr-only">. Alt+Up and Alt+Down move it.</span>
                      ) : null}
                    </>
                  }
                >
                  <CaseName
                    index={index}
                    name={one.name}
                    taken={cases.filter((_, at) => at !== index).map((each) => each.name)}
                    onRename={(name) => {
                      onChange(
                        cases.map((each, at) => (at === index ? { ...each, name } : each)),
                        { from: one.name, to: name },
                      );
                    }}
                  />
                  <CaseSentenceEditor
                    index={index}
                    name={one.name}
                    when={one.when}
                    took={ran}
                    onChange={(when) =>
                      onChange(cases.map((each, at) => (at === index ? { ...each, when } : each)))
                    }
                  />
                  <div className="flex justify-end border-line border-t pt-3">
                    <Button
                      size="small"
                      variant="danger"
                      onClick={() => {
                        // The editor is seen to close, and then its case goes.
                        setOpen(null);
                        const take = () => {
                          clearTimeout(timer);
                          removing.current = undefined;
                          keys.remove(index);
                          onChange(cases.filter((_, at) => at !== index));
                          // The row is gone: the focus goes to "+ Case", beside where it was.
                          onFrame(() => addButton.current?.focus());
                        };
                        const timer = setTimeout(take, LEAVE_MS);
                        removing.current = take;
                      }}
                    >
                      Remove case
                    </Button>
                  </div>
                </CaseEditorOpener>
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="px-3 py-2">
        <button
          ref={addButton}
          type="button"
          onClick={() => {
            onChange([...cases, { name: freeName("case", cases), when: "" }]);
            setOpening(cases.length);
          }}
          className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-control border border-line-control border-dashed bg-transparent px-3 text-body-sm text-ink-muted hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ring"
        >
          <Plus size={14} aria-hidden /> Case
        </button>
      </div>
      <div
        data-case={OTHERWISE}
        className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-2"
      >
        <WayDot type={targetOf?.(`case:${OTHERWISE}`)} />
        <span className="font-mono text-code text-ink">{OTHERWISE}</span>
        <span className="text-body-sm text-ink-muted">
          {cases.length === 0
            ? "every run goes this way, as there are no cases"
            : "when no case holds"}
        </span>
        {ran === OTHERWISE ? (
          <span className="basis-full pl-4 text-meta text-success">
            Went this way in the test run.
          </span>
        ) : null}
      </div>
      <span role="status" className="sr-only">
        {sort.said}
      </span>
    </div>
  );
}

/**
 * A case's row, the button that opens its editor: a popover beside a docked drawer, and a sheet
 * where the drawer is itself a sheet (a phone, a tablet), as a step's Options opens. Esc closes
 * it and the focus is back on the row.
 */
function CaseEditorOpener({
  open,
  onOpen,
  title,
  row,
  children,
}: {
  open: boolean;
  onOpen: (open: boolean) => void;
  title: string;
  row: ReactNode;
  children: ReactNode;
}) {
  const docked = useWide(WIDE.panel);
  // The editor is above the step's drawer: Escape in it closes the editor, and not the drawer too.
  const keepEscape = (event: KeyboardEvent) => {
    if (open && event.key === "Escape") event.stopPropagation();
  };
  const trigger = (
    <button /* button-look: a row of a list of cases */
      type="button"
      data-main=""
      aria-haspopup="dialog"
      aria-expanded={open}
      className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 bg-transparent py-2 pr-3 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2!"
      {...(docked ? {} : { onClick: () => onOpen(true) })}
    >
      {row}
    </button>
  );
  const body = <div className="vx-drawer flex min-w-0 flex-col gap-4">{children}</div>;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only keeps an Escape meant for the editor from reaching the drawer
    <div className="flex min-w-0 flex-1" onKeyDown={keepEscape}>
      {docked ? (
        <Popover
          trigger={trigger}
          title={title}
          titleHidden
          side="left"
          align="start"
          open={open}
          onOpenChange={onOpen}
        >
          <div className="flex w-[22rem] max-w-full min-w-0 flex-col gap-3">
            <div className="-mx-3 -mt-3 flex items-center justify-between gap-2 border-line border-b py-1.5 pr-1.5 pl-3">
              <p aria-hidden="true" className="m-0 truncate text-body-sm font-semibold text-ink">
                {title}
              </p>
              <button
                type="button"
                aria-label="Close the case"
                onClick={() => onOpen(false)}
                className={iconClassesOf("quiet", "medium")}
              >
                <X aria-hidden="true" size={16} />
              </button>
            </div>
            <div className="text-ink">{body}</div>
          </div>
        </Popover>
      ) : (
        <>
          {trigger}
          <Dialog open={open} onClose={() => onOpen(false)} title={title} size="sheet">
            {body}
          </Dialog>
        </>
      )}
    </div>
  );
}
