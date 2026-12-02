import {
  APPROVAL_OUTCOME_WORDS,
  checkExpression,
  type DetailRow,
  detailProblems,
  type FlowScope,
  MAX_APPROVAL_TITLE,
  MAX_DETAIL_ROWS,
  readDetail,
  schemaToScopeType,
  stepOutputSchema,
  writeDetail,
} from "@volvel/manifest";
import { Button, JsonView, SelectField, TextField } from "@volvel/ui";
import { useEffect, useMemo, useState } from "react";
import { describeType } from "../kit/celScope.ts";
import { CelField, useAnswer } from "./CelField.tsx";
import { typeWords } from "./CelPreview.tsx";
import { HEADING } from "./FlowInspector.tsx";
import { NamedRows } from "./FlowRows.tsx";
import { useFlowScope } from "./FlowScope.tsx";
import { ApproversFields, DurationField } from "./FlowStepFields.tsx";
import { detailSummary } from "./Operate.tsx";

/**
 * The approval step's panel: what the approver is shown as a list of fields, a preview of the
 * approver's view, who decides, how long to wait, and where each outcome goes. The detail is still
 * one CEL map in the flow (`{'Clinic': trigger.clinic}`): the rows read and write that text, and a
 * detail that is anything else is shown as an expression and left alone.
 */

/**
 * The detail's rows, read and written as the flow stores them, and what is wrong with them: in
 * `@volvel/manifest`, with the flow's other problems (#266, POLISH-013).
 */
export { type DetailRow, detailProblems, MAX_DETAIL_ROWS, readDetail, writeDetail };
/** The longest title of an approval. */
export const MAX_TITLE = MAX_APPROVAL_TITLE;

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
  const parsed = useMemo(() => readDetail(detail), [detail]);
  // The rows as last written here. While a value is being typed (`trigger.`) the map does not
  // parse, and the rows are still the rows: they stay rows until the detail is something else.
  const [written, setWritten] = useState<DetailRow[] | null>(null);
  const read = parsed ?? (written !== null && writeDetail(written) === detail ? written : null);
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
      onChange={(rows) => {
        setWritten(rows);
        onChange(writeDetail(rows));
      }}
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
  return (
    <NamedRows
      rows={rows.map((row) => ({ name: row.label, value: row.value }))}
      onChange={(next) => onChange(next.map((row) => ({ label: row.name, value: row.value })))}
      listLabel="Fields the approver sees"
      itemWord="field"
      addLabel="Field"
      max={MAX_DETAIL_ROWS}
      nameLabel="Label"
      namePrefix="label"
      nameProblem={(list, at) =>
        rowProblem(
          list.map((row) => ({ label: row.name, value: row.value })),
          at,
        )
      }
      fresh={(list) => ({
        name: nextLabel(list.map((row) => ({ label: row.name, value: row.value }))),
        value: "",
      })}
      expressionOf={(_row, at) => ({
        field: `detail/${at}`,
        placeholder: "Choose what it shows",
        preview: false,
      })}
      empty="No fields. The approver sees the title and nothing else. Add a field to show what is being approved."
      unfinished="This field has no value yet. Choose what it shows, or remove it."
      actions={
        <Button size="small" variant="quiet" onClick={onText}>
          Write as an expression
        </Button>
      }
      notes={
        <p className="m-0 text-meta text-ink-muted">
          Each field is a label and a value from the run. It replaces typing a {"{…}"} expression.
        </p>
      }
    />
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
