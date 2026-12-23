import {
  RESPONSE_HEADER_REDIRECT,
  RESPONSE_HEADERS_ALLOWED,
  responseHeaderAllowed,
} from "@volvel/manifest";
import * as fuzzy from "@volvel/markup/fuzzy";
import { Button, ComboboxField, type Option } from "@volvel/ui";
import { useState } from "react";
import { CelField, shortJson, useAnswer } from "./CelField.tsx";
import { HEADING } from "./FlowInspector.tsx";
import { type NamedRow, NamedRows, useMapRows, useResultType } from "./FlowRows.tsx";
import { unquoted } from "./FlowSteps.tsx";

/**
 * The Answer the request step's panel: the status from a list, the headers as rows whose names
 * come from a list of the usual ones, the body with how it is sent, and a preview of what the
 * caller is sent, worked out from the test run.
 */

/** The longest answer, as the engine measures it: the JSON of `{ status, headers, body }`. */
export const MAX_ANSWER_LENGTH = 256 * 1024;
/** The most headers an answer sends. */
export const MAX_HEADERS = 20;

/** The statuses an answer is usually sent with. Any from 200 to 599 may be typed. */
export const STATUSES: [number, string][] = [
  [200, "OK"],
  [201, "Created"],
  [202, "Accepted"],
  [204, "No Content"],
  // A redirect: the one answer that may set `location`.
  [301, "Moved Permanently"],
  [302, "Found"],
  [303, "See Other"],
  [307, "Temporary Redirect"],
  [308, "Permanent Redirect"],
  [400, "Bad Request"],
  [401, "Unauthorized"],
  [403, "Forbidden"],
  [404, "Not Found"],
  [409, "Conflict"],
  [422, "Unprocessable Content"],
  [500, "Internal Server Error"],
];

/** Header names an answer usually sets; none a flow is refused. `location` only on a redirect. */
export const COMMON_HEADERS = [...RESPONSE_HEADERS_ALLOWED, RESPONSE_HEADER_REDIRECT];

/** Names are the same name whatever their case. */
const sameHeader = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Whether a status is a redirect, the only answer that may say where to go. */
const redirect = (status: number) => status >= 300 && status <= 399;

const statusText = (status: number) => STATUSES.find(([code]) => code === status)?.[1];

/** A typed status, when it is one an answer may have. */
export function statusOf(typed: string): number | undefined {
  const text = typed.trim();
  if (!/^\d{3}$/.test(text)) return undefined;
  const status = Number(text);
  return status >= 200 && status <= 599 ? status : undefined;
}

/** Why a header's name cannot be used, or nothing. Names are the same name whatever their case. */
export function headerProblem(
  rows: readonly NamedRow[],
  at: number,
  status = 200,
  /** The name each row is stored under: the row that asks for another's is the one refused. */
  stored?: readonly string[],
): string | undefined {
  const name = rows[at]?.name ?? "";
  if (!name.trim()) return "A name is needed.";
  if (
    stored
      ? stored[at] !== name
      : rows.some((row, other) => other < at && sameHeader(row.name, name))
  )
    return `The header "${name}" is set twice. Each needs its own.`;
  if (!/^[A-Za-z0-9-]+$/.test(name)) return "Letters, digits and hyphens only.";
  if (name.toLowerCase() === RESPONSE_HEADER_REDIRECT && !redirect(status))
    return `A flow sets "${name}" only on a redirect: choose a status from 300 to 399.`;
  if (!responseHeaderAllowed(name, status)) return `A flow cannot set the header "${name}".`;
  return undefined;
}

/** The size of what the engine stores and sends, in characters, as it measures it. */
export const answerLength = (status: number, headers: Record<string, unknown>, body: unknown) =>
  JSON.stringify({ status, headers, body: body ?? null }).length;

const sizeWords = (length: number) =>
  length < 1024 ? `${length} characters` : `${(length / 1024).toFixed(length < 10240 ? 1 : 0)} KB`;

/** A combobox of the usual values of a list, that also takes one typed, when it is usable. */
function OpenCombobox({
  label,
  field,
  value,
  options,
  usable,
  typedLabel,
  typedDisabled,
  onChange,
  hint,
  error,
  labelHidden,
}: {
  labelHidden?: boolean;
  label: string;
  field: string;
  value: string | undefined;
  options: Option[];
  usable: (typed: string) => boolean;
  typedLabel: (typed: string) => string;
  /** A typed value that cannot be chosen: it is shown grayed out, and its label says why. */
  typedDisabled?: (typed: string) => boolean;
  onChange: (value: string | undefined) => void;
  hint?: string;
  error?: string | undefined;
}) {
  const [typed, setTyped] = useState("");
  const narrowed = fuzzy.rank(typed, options, ["label", "value"]);
  const own = typed.trim();
  const shown: Option[] = [
    ...(value && !options.some((one) => one.value === value) && (own === "" || value.includes(own))
      ? [{ value, label: value }]
      : []),
    ...narrowed,
    ...(own && usable(own) && !options.some((one) => one.value === own) && own !== value
      ? [{ value: own, label: typedLabel(own), disabled: typedDisabled?.(own) ?? false }]
      : []),
  ];
  return (
    <ComboboxField
      label={label}
      field={field}
      value={value}
      options={shown}
      onSearch={setTyped}
      {...(labelHidden ? { labelHidden } : {})}
      onChange={onChange}
      {...(hint ? { hint } : {})}
      {...(error ? { error } : {})}
    />
  );
}

/** The status an answer is sent with, from the usual ones or typed. */
export function StatusField({
  status,
  onChange,
}: {
  status: number | undefined;
  onChange: (status: number | undefined) => void;
}) {
  return (
    <OpenCombobox
      label="Status"
      field="status"
      value={String(status ?? 200)}
      options={STATUSES.map(([code, words]) => ({
        value: String(code),
        label: `${code} ${words}`,
      }))}
      usable={(typed) => statusOf(typed) !== undefined}
      typedLabel={(typed) => `${typed} ${statusText(Number(typed)) ?? ""}`.trim()}
      hint="Choose one, or type any from 200 to 599."
      onChange={(value) => {
        const next = value === undefined ? undefined : statusOf(value);
        onChange(next === 200 ? undefined : next);
      }}
    />
  );
}

/** A header's value as the engine sends it: one line of text, or why it is not. */
function HeaderLine({ name, value }: { name: string; value: string }) {
  const answer = useAnswer(value, undefined);
  const said =
    answer && "value" in answer
      ? typeof answer.value === "string" && !/[\r\n]/.test(answer.value)
        ? answer.value
        : undefined
      : undefined;
  return (
    <div className="min-w-0 break-all font-mono text-code-sm">
      <span className="text-ink">{name}</span>
      <span className="text-ink-muted">: </span>
      {said !== undefined ? (
        <span className="text-ink">{said}</span>
      ) : !answer && unquoted(value) !== undefined ? (
        <span className="text-ink">{unquoted(value)}</span>
      ) : answer?.error ? (
        <span className="text-danger">{answer.error}</span>
      ) : answer && "value" in answer ? (
        <span className="text-danger">not one line of text</span>
      ) : (
        <span className="text-ink-subtle">{value.trim() === "" ? "no value yet" : value}</span>
      )}
    </div>
  );
}

/** What the caller will be sent, worked out from the run under the editor. */
export function AnswerPreview({
  status,
  headers,
  body,
}: {
  status: number;
  headers: Record<string, string>;
  body: string;
}) {
  const answer = useAnswer(body, undefined);
  const known = answer !== undefined && "value" in answer && !answer.error;
  const length = known ? answerLength(status, headers, answer.value) : undefined;
  const over = length !== undefined && length > MAX_ANSWER_LENGTH;
  const words = statusText(status);
  return (
    <section
      aria-label="What will be sent"
      data-preview="answer"
      className="flex min-w-0 flex-col gap-2 rounded-control border border-line bg-sunken p-3"
    >
      <h4 className={`m-0 ${HEADING}`}>What will be sent</h4>
      <p className="m-0 font-mono text-code-sm text-ink">
        {status}
        {words ? ` ${words}` : ""}
      </p>
      {Object.keys(headers).length > 0 ? (
        <div className="flex min-w-0 flex-col gap-0.5">
          {Object.entries(headers).map(([name, value]) => (
            <HeaderLine key={name} name={name} value={value} />
          ))}
        </div>
      ) : null}
      {body.trim() === "" ? (
        <p className="m-0 text-meta text-ink-muted">No body.</p>
      ) : answer?.error ? (
        <p className="m-0 break-words font-mono text-code-sm text-danger" role="status">
          {answer.error}
        </p>
      ) : known ? (
        <p className="m-0 break-all font-mono text-code-sm text-ink">
          {typeof answer.value === "string" ? answer.value.slice(0, 400) : shortJson(answer.value)}
        </p>
      ) : (
        <p className="m-0 text-meta text-ink-muted" role="status">
          {answer?.note ?? "Run a test to see the body as it will be sent."}
        </p>
      )}
      {length !== undefined ? (
        <p className={`m-0 text-meta ${over ? "text-danger" : "text-ink-muted"}`} role="status">
          {over
            ? `${sizeWords(length)}: more than the 256 KB an answer may be. The step would fail. Answer with less, and let the caller fetch the rest.`
            : `${sizeWords(length)} of the 256 KB an answer may be.`}
        </p>
      ) : null}
    </section>
  );
}

/** How the body is sent, from what it gives. */
function BodyNote({ body }: { body: string }) {
  const type = useResultType(body, "body");
  if (body.trim() === "") return null;
  const said =
    type?.kind === "object" || type?.kind === "list"
      ? "Sent as JSON."
      : type?.kind === "string"
        ? "Sent as text."
        : type && type.kind !== "any"
          ? "Sent as JSON."
          : "An object or a list is sent as JSON, and text as it is.";
  return <p className="m-0 text-meta text-ink-muted">{said}</p>;
}

/** INPUT of an Answer step: status, headers and body, and what will be sent. */
export function AnswerInput({
  node,
  onChange,
}: {
  node: Record<string, unknown>;
  onChange: (change: Record<string, unknown>) => void;
}) {
  const headers = (node.headers as Record<string, string> | undefined) ?? {};
  const body = (node.body as string | undefined) ?? "";
  const status = node.status as number | undefined;
  const [rows, setRows, stored] = useMapRows(
    headers,
    (values) => onChange({ headers: Object.keys(values).length > 0 ? values : undefined }),
    sameHeader,
  );
  // A refused header stays in the list with its reason, and is not among what will be sent.
  const sent = Object.fromEntries(
    rows
      .filter((_, at) => !headerProblem(rows, at, status ?? 200, stored))
      .map((row) => [row.name, row.value]),
  );
  /** Whether another row than this name's has it: names are the same name whatever their case. */
  const taken = (name: string, own: string) =>
    name.toLowerCase() !== own.toLowerCase() &&
    rows.some((row) => row.name.toLowerCase() === name.toLowerCase());
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <StatusField status={status} onChange={(next) => onChange({ status: next })} />
      <div className="flex min-w-0 flex-col gap-2">
        <h4 className={`m-0 ${HEADING}`}>Headers</h4>
        <NamedRows
          rows={rows}
          onChange={setRows}
          listLabel="Headers"
          itemWord="header"
          addLabel="Header"
          max={MAX_HEADERS}
          nameLabel="Header name"
          nameProblem={(list, at) => headerProblem(list, at, status ?? 200, stored)}
          nameInput={(props) => (
            <OpenCombobox
              label={props.label}
              labelHidden
              field={props.name}
              value={props.value || undefined}
              options={COMMON_HEADERS.map((name) => ({
                value: name,
                label: taken(name, props.value)
                  ? `${name} (already in the list)`
                  : responseHeaderAllowed(name, status ?? 200)
                    ? name
                    : `${name} (on a redirect only)`,
                disabled: taken(name, props.value),
              }))}
              usable={(typed) => /^[A-Za-z0-9-]+$/.test(typed)}
              typedLabel={(typed) =>
                taken(typed, props.value)
                  ? `${typed} (already in the list)`
                  : responseHeaderAllowed(typed, status ?? 200)
                    ? typed
                    : typed.toLowerCase() === RESPONSE_HEADER_REDIRECT
                      ? `${typed} (on a redirect only)`
                      : `${typed} (a flow may not set it)`
              }
              typedDisabled={(typed) => taken(typed, props.value)}
              error={props.error}
              // A box left with nothing chosen keeps the name it had: a header is renamed, not emptied.
              onChange={(value) => {
                if (value) props.onChange(value);
              }}
            />
          )}
          fresh={(list) => {
            const names = new Set(list.map((row) => row.name.toLowerCase()));
            const usual = COMMON_HEADERS.find(
              (name) => responseHeaderAllowed(name, status ?? 200) && !names.has(name),
            );
            let own = "x-header";
            for (let n = 2; names.has(own); n++) own = `x-header-${n}`;
            return { name: usual ?? own, value: "" };
          }}
          expressionOf={(row) => ({
            field: `headers/${row.name}`,
            expect: "string",
            preview: false,
          })}
          empty="No headers. The answer is sent with the usual ones."
          unfinished="This header has no value yet. Choose the text it sends, or remove it."
          notes={
            <p className="m-0 text-meta text-ink-muted">
              Each header's value is one line of text. A flow can set{" "}
              {RESPONSE_HEADERS_ALLOWED.join(", ")}, and headers of its own whose names start with
              x-. It cannot set the x- headers of the server or of a proxy, such as x-forwarded-for
              and x-accel-redirect. It can set location only on a redirect, with a status from 300
              to 399.
            </p>
          }
        />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <CelField
          name="respond-body"
          field="body"
          label="Body"
          required={false}
          value={body}
          placeholder="No body"
          onChange={(next) => onChange({ body: next === "" ? undefined : next })}
        />
        <BodyNote body={body} />
      </div>
      <AnswerPreview status={status ?? 200} headers={sent} body={body} />
    </div>
  );
}

/** What RUNS says of an Answer step: whether there is a request for it to answer, and where to set one. */
export function AnswerRunsNote({
  starts,
  onChoose,
}: {
  /** The flow's webhook starts, and whether each waits for the flow to answer. */
  starts: { id: string; waits: boolean }[];
  onChoose: (id: string) => void;
}) {
  if (starts.some((one) => one.waits)) {
    return (
      <p className="m-0 text-meta text-ink-muted">
        The first Answer step to run is the answer; the flow carries on after it.
      </p>
    );
  }
  return (
    <div
      role="status"
      className="flex min-w-0 flex-col gap-1 rounded-control border border-attention/45 bg-attention-soft px-3 py-2 text-body-sm"
    >
      {starts.length === 0 ? (
        <p className="m-0 break-words">
          This flow has no webhook start, so this step has no request to answer and does nothing.
        </p>
      ) : (
        <>
          <p className="m-0 break-words">
            No webhook start of this flow waits for its answer, so this step does nothing. Set "The
            request is answered" to "By the flow" on:
          </p>
          <span className="flex flex-wrap gap-2">
            {starts.map((one) => (
              <Button key={one.id} size="small" variant="quiet" onClick={() => onChoose(one.id)}>
                <span className="font-mono">{one.id}</span>
              </Button>
            ))}
          </span>
        </>
      )}
    </div>
  );
}
