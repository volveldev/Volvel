import {
  APPROVAL_OUTCOME_WORDS,
  checkExpression,
  type FlowScope,
  schemaToScopeType,
  stepOutputSchema,
} from "@volvel/manifest";
import {
  Button,
  JsonView,
  MoveButtons,
  SelectField,
  TextField,
  useFlip,
  useKeys,
} from "@volvel/ui";
import { X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cel, isNode, type Node } from "../flowRename.ts";
import { describeType } from "../kit/celScope.ts";
import { CelField, useAnswer } from "./CelField.tsx";
import { typeWords } from "./CelPreview.tsx";
import { HEADING } from "./FlowInspector.tsx";
import { useFlowScope } from "./FlowScope.tsx";
import { ApproversFields, DurationField } from "./FlowStepFields.tsx";
import { detailSummary } from "./Operate.tsx";

/**
 * The approval step's panel: what the approver is shown as a list of fields, a preview of the
 * approver's view, who decides, how long to wait, and where each outcome goes. The detail is still
 * one CEL map in the flow (`{'Clinic': trigger.clinic}`): the rows read and write that text, and a
 * detail that is anything else is shown as an expression and left alone.
 */

/** The most rows of the detail, as a set step's values. */
export const MAX_DETAIL_ROWS = 50;
/** The longest title of an approval. */
export const MAX_TITLE = 200;

export interface DetailRow {
  label: string;
  /** A CEL expression; empty while the row is new. */
  value: string;
}

const quote = (label: string) =>
  `'${label.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\r/g, "\\r")}'`;

/**
 * The rows as the map the flow stores, or nothing for no rows. A row with no value yet is written
 * as empty text, so that the map still parses and the row is still there to be filled: it is
 * said to be unfinished, as an empty value of a set step is.
 */
export function writeDetail(rows: readonly DetailRow[]): string | undefined {
  if (rows.length === 0) return undefined;
  return `{${rows.map((row) => `${quote(row.label)}: ${row.value.trim() === "" ? "''" : row.value.trim()}`).join(", ")}}`;
}

/**
 * The rows of a detail that is a map literal with plain string keys, or `null` for anything else
 * (a call, a variable, a key that is computed): that is left to be written as an expression. No
 * detail is no rows.
 */
export function readDetail(expression: string | undefined): DetailRow[] | null {
  const text = (expression ?? "").trim();
  if (text === "") return [];
  if (!text.startsWith("{") || !text.endsWith("}")) return null;
  let ast: unknown;
  try {
    ast = cel.parse(text).ast;
  } catch {
    return null;
  }
  if (!isNode(ast) || ast.op !== "map" || !Array.isArray(ast.args)) return null;
  const entries = ast.args as [Node, Node][];
  if (entries.length > MAX_DETAIL_ROWS) return null;
  const rows: DetailRow[] = [];
  for (let at = 0; at < entries.length; at++) {
    const [key] = entries[at] as [Node, Node];
    if (!isNode(key) || key.op !== "value" || typeof key.args !== "string") return null;
    // The value is the text between its key's colon and the next key (or the closing brace):
    // a range of the parser's covers a value that ends in a parenthesis short.
    const next = entries[at + 1];
    const end = next ? next[0].range.start : text.length - 1;
    const between = text.slice(key.range.end, end);
    const colon = between.match(/^\s*:/);
    if (!colon) return null;
    const value = between
      .slice(colon[0].length)
      .replace(/\s*,\s*$/, "")
      .trim();
    if (value !== "") {
      try {
        cel.parse(value);
      } catch {
        return null;
      }
    }
    rows.push({ label: key.args, value: value === "''" ? "" : value });
  }
  // What was read must write back to the same map, or it is not one this panel may rewrite.
  const again = writeDetail(rows);
  try {
    const parsed = again ? cel.parse(again).ast : undefined;
    if (!isNode(parsed) || !Array.isArray(parsed.args) || parsed.args.length !== rows.length)
      return rows.length === 0 ? rows : null;
  } catch {
    return null;
  }
  return rows;
}

/** What is wrong with an approval's fields, as the words and the field they are about. */
export function detailProblems(id: string, node: Record<string, unknown>): { message: string }[] {
  const rows = readDetail(typeof node.detail === "string" ? node.detail : undefined);
  if (!rows) return [];
  const found: { message: string }[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.label.trim() === "") {
      found.push({ message: `${id} shows the approver a field with no label.` });
      continue;
    }
    if (seen.has(row.label)) {
      found.push({
        message: `${id} shows the approver "${row.label}" twice. Each field needs its own label.`,
      });
    }
    seen.add(row.label);
    if (row.value === "") {
      found.push({ message: `${id} shows the approver "${row.label}" with no value yet.` });
    }
  }
  return found;
}

let rowNumber = 0;
const nextLabel = (rows: readonly DetailRow[]) => {
  let label = `Field ${rows.length + 1}`;
  for (let n = rows.length + 2; rows.some((row) => row.label === label); n++) label = `Field ${n}`;
  return label;
};

/** A label of the panel's own sections, in the design's small capitals. */
const Sub = ({ children }: { children: string }) => (
  <h4 className={`m-0 ${HEADING}`}>{children}</h4>
);

const rowProblem = (rows: readonly DetailRow[], at: number): string | undefined => {
  const label = rows[at]?.label ?? "";
  if (label.trim() === "") return "A label is needed.";
  if (rows.some((row, other) => other < at && row.label === label))
    return `The label "${label}" is used twice. Each needs its own.`;
  return undefined;
};

// ----- What the approver is shown -----

/**
 * The fields the approver is shown: rows of a label and a value, in the order they are listed.
 * The label is the key of the stored map. A detail that is not a plain map is an expression.
 */
export function ApprovalFields({
  detail,
  onChange,
}: {
  detail: string | undefined;
  onChange: (detail: string | undefined) => void;
}) {
  const read = useMemo(() => readDetail(detail), [detail]);
  // A map written by hand can be turned into an expression, and back while it is one still.
  const [asText, setAsText] = useState(read === null);
  useEffect(() => {
    if (read === null) setAsText(true);
  }, [read]);
  if (asText || read === null) {
    return (
      <div className="flex min-w-0 flex-col gap-2">
        <CelField
          name="detail"
          field="detail"
          label="Detail to show"
          required={false}
          value={detail ?? ""}
          expect="object"
          onChange={(value) => onChange(value === "" ? undefined : value)}
          hint={
            read === null
              ? "This is written as an expression, so its fields are not listed here. It must give a map, such as {'Clinic': trigger.clinic}."
              : "Written as an expression. Its fields can be listed again."
          }
        />
        {read !== null ? (
          <div>
            <Button size="small" onClick={() => setAsText(false)}>
              Show as fields
            </Button>
          </div>
        ) : null}
      </div>
    );
  }
  return (
    <Rows
      rows={read}
      onChange={(rows) => onChange(writeDetail(rows))}
      onText={() => setAsText(true)}
    />
  );
}

function Rows({
  rows,
  onChange,
  onText,
}: {
  rows: DetailRow[];
  onChange: (rows: DetailRow[]) => void;
  onText: () => void;
}) {
  const keys = useKeys(rows.length);
  const flip = useFlip<HTMLUListElement>(keys.keys.join(" "));
  const list = useRef<HTMLDivElement>(null);
  const [focusLast, setFocusLast] = useState(0);
  // After Add, the new row's label takes the focus, so that typing goes on from the button.
  useEffect(() => {
    if (focusLast === 0) return;
    const inputs = list.current?.querySelectorAll<HTMLInputElement>('input[name^="label-"]');
    const last = inputs?.[inputs.length - 1];
    last?.focus();
    last?.select();
  }, [focusLast]);
  const put = (at: number, change: Partial<DetailRow>) =>
    onChange(rows.map((row, index) => (index === at ? { ...row, ...change } : row)));
  const full = rows.length >= MAX_DETAIL_ROWS;
  return (
    <div ref={list} className="flex min-w-0 flex-col gap-2">
      {rows.length === 0 ? (
        <p className="m-0 text-meta text-ink-muted">
          No fields. The approver sees the title and nothing else. Add a field to show what is being
          approved.
        </p>
      ) : (
        <ul
          ref={flip}
          aria-label="Fields the approver sees"
          className="m-0 flex list-none flex-col gap-2 p-0"
        >
          {rows.map((row, at) => {
            const key = keys.keys[at] as string;
            return (
              <li key={key} data-flip-key={key} className="min-w-0">
                <fieldset className="m-0 flex min-w-0 flex-col gap-2 rounded-control border border-line p-2">
                  <legend className="sr-only">{`Field ${at + 1}${row.label ? `, ${row.label}` : ""}`}</legend>
                  <div className="flex min-w-0 items-start gap-1">
                    <div className="min-w-0 flex-1">
                      <TextField
                        name={`label-${key}`}
                        label="Label"
                        labelHidden
                        value={row.label}
                        error={rowProblem(rows, at)}
                        onChange={(label) => put(at, { label })}
                      />
                    </div>
                    <MoveButtons
                      label={row.label || `field ${at + 1}`}
                      at={at}
                      count={rows.length}
                      onMove={(by) => {
                        keys.move(at, at + by);
                        const next = [...rows];
                        const [taken] = next.splice(at, 1);
                        next.splice(at + by, 0, taken as DetailRow);
                        onChange(next);
                      }}
                    />
                    <Button
                      size="small"
                      variant="quiet"
                      aria-label={`Remove ${row.label || `field ${at + 1}`}`}
                      onClick={() => {
                        keys.remove(at);
                        onChange(rows.filter((_, index) => index !== at));
                      }}
                    >
                      <X aria-hidden="true" size={14} />
                    </Button>
                  </div>
                  <CelField
                    name={`value-${key}`}
                    field={`detail/${at}`}
                    label="Value"
                    required
                    preview={false}
                    value={row.value}
                    placeholder="Choose what it shows"
                    onChange={(value) => put(at, { value })}
                  />
                  {row.value === "" ? (
                    <p className="m-0 text-meta text-attention">
                      This field has no value yet. Choose what it shows, or remove it.
                    </p>
                  ) : null}
                </fieldset>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="small"
          disabled={full}
          onClick={() => {
            onChange([...rows, { label: nextLabel(rows), value: "" }]);
            setFocusLast(++rowNumber);
          }}
        >
          Field
        </Button>
        <Button size="small" variant="quiet" onClick={onText}>
          Write as an expression
        </Button>
      </div>
      {full ? (
        <p className="m-0 text-meta text-ink-muted">An approval shows {MAX_DETAIL_ROWS} at most.</p>
      ) : null}
      <p className="m-0 text-meta text-ink-muted">
        Each field is a label and a value from the run. It replaces typing a {"{…}"} expression.
      </p>
    </div>
  );
}

// ----- The approver's view -----

/** One field of the preview when no value is known: its label and what kind of value it will be. */
function KindRow({
  row,
  scope,
  failed,
}: {
  row: DetailRow;
  scope: FlowScope | undefined;
  /** The whole map failed: this field says whether it is the one. */
  failed: boolean;
}) {
  const own = useAnswer(failed ? row.value : "", undefined);
  const kind = useMemo(() => {
    if (!scope || row.value === "") return undefined;
    try {
      return checkExpression(row.value, scope).type;
    } catch {
      return undefined;
    }
  }, [scope, row.value]);
  return (
    <div className="min-w-0">
      <dt className="text-meta text-ink-muted break-words">{row.label || "No label"}</dt>
      <dd className="m-0 min-w-0 break-words text-body-sm">
        {row.value === "" ? (
          <span className="text-attention">No value yet</span>
        ) : own?.error ? (
          <span className="font-mono text-code-sm text-danger" role="status">
            {own.error}
          </span>
        ) : own && "value" in own ? (
          <span className="font-mono text-code-sm">{JSON.stringify(own.value)}</span>
        ) : (
          <span className="text-ink-subtle">{typeWords(kind) || "a value"}</span>
        )}
      </dd>
    </div>
  );
}

/**
 * What the approver will see, worked out with the test run's data: the queue's line and the open
 * approval's detail, drawn by the same pieces Operate draws them with. With no run it shows what
 * each field is, never made-up values.
 */
export function ApproverPreview({ title, detail }: { title: string; detail: string | undefined }) {
  const answer = useAnswer(detail ?? "", undefined);
  const { shared, scope } = useFlowScope("detail");
  const rows = useMemo(() => readDetail(detail), [detail]);
  const has = (detail ?? "").trim() !== "";
  const state = !has
    ? "none"
    : answer?.error
      ? "error"
      : answer && "value" in answer
        ? "values"
        : !answer && shared?.samples
          ? "working"
          : "kinds";
  const said = state === "values" ? (answer?.value as unknown) : undefined;
  return (
    <section
      aria-label="What the approver sees"
      data-preview="approver"
      className="flex min-w-0 flex-col gap-3 rounded-control border border-line bg-sunken p-3"
    >
      <Sub>The approver sees</Sub>
      <p className="m-0 break-words text-body font-semibold">
        {title.trim() === "" ? <span className="text-ink-subtle">No title yet</span> : title}
      </p>
      {state === "values" ? (
        <>
          {detailSummary(said) ? (
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-label text-ink-subtle uppercase">In the queue</span>
              <p className="m-0 break-words text-body-sm text-ink-muted">{detailSummary(said)}</p>
            </div>
          ) : null}
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="text-label text-ink-subtle uppercase">What it asks about</span>
            <JsonView label="Detail" value={said} maxHeight="16rem" />
          </div>
        </>
      ) : state === "none" ? (
        <p className="m-0 text-meta text-ink-muted">No fields: only the title.</p>
      ) : (
        <>
          {state === "error" ? (
            <p className="m-0 break-words font-mono text-code-sm text-danger" role="status">
              {answer?.error}
            </p>
          ) : null}
          {rows && rows.length > 0 ? (
            <dl className="m-0 grid min-w-0 grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-2">
              {rows.map((row, at) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: two rows may share words while typed
                <KindRow key={at} row={row} scope={scope} failed={state === "error"} />
              ))}
            </dl>
          ) : null}
          <p className="m-0 text-meta text-ink-muted" role="status">
            {state === "working"
              ? "Working out the values…"
              : (answer?.note ?? "Run a test to see real values.")}
          </p>
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" disabled aria-label="Approve (preview, not active)">
          Approve
        </Button>
        <Button disabled aria-label="Refuse (preview, not active)">
          Refuse…
        </Button>
        <span className="text-meta text-ink-subtle">Preview</span>
      </div>
    </section>
  );
}

/** What the approver is shown: the title, its fields as rows, and the preview of it all. */
export function ApprovalInput({
  node,
  onChange,
}: {
  node: Record<string, unknown>;
  onChange: (change: Record<string, unknown>) => void;
}) {
  const detail = typeof node.detail === "string" ? node.detail : undefined;
  const title = typeof node.title === "string" ? node.title : "";
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <TextField
        name="title"
        label="What is being approved"
        maxLength={MAX_TITLE}
        showCount
        value={title}
        onChange={(next) => onChange({ title: next })}
      />
      <div className="flex min-w-0 flex-col gap-2">
        <Sub>Shows the approver</Sub>
        <ApprovalFields detail={detail} onChange={(next) => onChange({ detail: next })} />
        <ApproverPreview title={title} detail={detail} />
      </div>
    </div>
  );
}

// ----- Who decides, and for how long -----

export function ApprovalWho({
  root,
  node,
  onChange,
}: {
  root: string;
  node: Record<string, unknown>;
  onChange: (change: Record<string, unknown>) => void;
}) {
  const seconds = node.timeoutSeconds as number | undefined;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <ApproversFields
        root={root}
        value={node.approvers as { groups?: string[]; roles?: string[] } | undefined}
        onChange={(approvers) => onChange({ approvers })}
      />
      <DurationField
        name="timeout"
        label="Gives up after"
        value={seconds}
        required={false}
        hint={
          seconds
            ? "Then the step takes the timed out way. Where that goes is chosen below."
            : "Never: it waits as long as it takes."
        }
        onChange={(timeoutSeconds) => onChange({ timeoutSeconds })}
      />
      <SelectField
        name="surface"
        label="Listed in"
        hint="An approval is always listed in this workspace. One that matters beyond it can be listed for the whole tenant too."
        value={(node.surface as string) ?? "workspace"}
        options={[
          { value: "workspace", label: "This workspace" },
          { value: "tenant", label: "This workspace and the tenant" },
        ]}
        onChange={(surface) => onChange({ surface: surface === "tenant" ? "tenant" : undefined })}
      />
    </div>
  );
}

// ----- Where each outcome goes -----

const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Words for each outcome, and what the engine does when it has no connection (`#failUnrouted`). */
export const OUTCOME_WORDS: Record<string, { label: string; none: string }> = {
  "case:approved": { label: cap(APPROVAL_OUTCOME_WORDS.approved), none: "End of flow" },
  "case:refused": { label: cap(APPROVAL_OUTCOME_WORDS.refused), none: "Fail the run" },
  "case:timed_out": { label: cap(APPROVAL_OUTCOME_WORDS.timed_out), none: "Fail the run" },
};

/**
 * How `ConnectionsBody` words an approval's outcomes. "Gave up" is only an outcome when the step
 * gives up, so it is shown only then, or while a connection from it is still there to take away.
 */
export function describeOutcome(
  node: Record<string, unknown>,
  connected: (handle: string) => boolean,
): (port: { id: string; label: string }) => { label: string; none: string } | null {
  return (port) => {
    const words = OUTCOME_WORDS[port.id];
    if (!words) return { label: port.label, none: "End of flow" };
    if (port.id === "case:timed_out" && !node.timeoutSeconds && !connected(port.id)) return null;
    return words;
  };
}

/** What the outcomes mean, and what the next steps may read: under the pickers. */
export function ApprovalOutcomesNote({ node }: { node: Record<string, unknown> }) {
  const gives = useMemo(() => {
    try {
      const type = schemaToScopeType(stepOutputSchema(node as never));
      if (type.kind !== "object") return [];
      return Object.entries(type.fields).map(
        ([name, field]) =>
          `${name} (${describeType(field.type)}${field.optional ? ", when there is one" : ""})`,
      );
    } catch {
      return [];
    }
  }, [node]);
  return (
    <div className="flex min-w-0 flex-col gap-1 text-meta text-ink-muted">
      <p className="m-0">
        Once decided, the flow carries on by the step chosen for that outcome. An outcome with no
        step ends the flow: approved ends it well, refused and gave up end it as failed.
      </p>
      {!node.timeoutSeconds ? (
        <p className="m-0">Gave up is not used: it waits as long as it takes.</p>
      ) : null}
      {gives.length > 0 ? (
        <p className="m-0">
          <span className="font-medium text-ink">It gives:</span> {gives.join(", ")}.
        </p>
      ) : null}
    </div>
  );
}

/** The words under IF IT FAILS for an approval: a decision is not a failure. */
export const APPROVAL_FAILS_NOTE =
  "Only a real failure comes here, such as the fields failing to work out. A refusal or giving up is not a failure: it leaves by its own outcome above.";
