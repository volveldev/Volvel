import {
  FLOW_STARTS,
  type FlowBody,
  formInputSchema,
  type SchemaContext,
  schemaToScopeType,
} from "@volvel/manifest";
import {
  CheckboxField,
  ComboboxField,
  Dialog,
  type JsonSchema,
  type Option,
  SchemaForm,
} from "@volvel/ui";
import { Check, Clock, ExternalLink, Globe, Hand, ListChecks, Minus, Zap } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import type { FlowContracts } from "../kit/flowContracts.ts";
import { listenChoices } from "../kit/platformEvents.ts";
import {
  EventStartFields,
  InputSchemaField,
  type StartSettings,
  switchStart,
  TagsField,
} from "./FlowStepFields.tsx";
import { FormDesigner, newForm, WebhookSettings } from "./FlowSteps.tsx";
import { DrawerRow, HEADING } from "./flow/StepDrawer.tsx";
import { GivesRows } from "./flow/StepGives.tsx";
import { WhenFields } from "./ScheduleForm.tsx";
import { type Sends, startsTable, typeWord } from "./startSends.ts";

/**
 * A start step's panel (boards 5 and 9): how it starts, as a row that opens the five kinds; what it
 * takes, as a list of fields, one row each, with the form people get behind Preview; the event it
 * listens for and the filter; a webhook's body; a schedule in plain terms with its next runs; and a
 * table of what each start of the flow sends. One place for the five kinds, so the flow editor
 * draws a start the one way.
 */

type StartKind = "manual" | "event" | "schedule" | "webhook" | "form";

const KINDS: { type: StartKind; label: string; icon: typeof Hand }[] = [
  { type: "manual", label: "By hand", icon: Hand },
  { type: "event", label: "Event", icon: Zap },
  { type: "schedule", label: "Schedule", icon: Clock },
  { type: "webhook", label: "Webhook", icon: Globe },
  { type: "form", label: "Form", icon: ListChecks },
];

/** A start of a kind not seen before, as it begins. */
export const freshFlowStart = (type: string): StartSettings =>
  type === "schedule"
    ? { type, cron: "0 8 * * *" }
    : type === "event"
      ? { type, event: "" }
      : type === "form"
        ? (newForm() as unknown as StartSettings)
        : { type };

const Heading = ({ children, aside }: { children: ReactNode; aside?: ReactNode }) => (
  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
    <h4 className="m-0 text-meta font-medium uppercase tracking-wide text-ink-subtle">
      {children}
    </h4>
    {aside ? <span className="text-meta text-ink-subtle">{aside}</span> : null}
  </div>
);

/** The five kinds of start, as cards: one choice, with the arrow keys. */
export function StartKinds({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (type: StartKind) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset
      className="m-0 grid min-w-0 grid-cols-[repeat(auto-fit,minmax(3.5rem,1fr))] gap-1.5 rounded-control border border-line bg-surface p-1.5"
      disabled={disabled === true}
    >
      <legend className="sr-only">How it starts</legend>
      {KINDS.map(({ type, label, icon: Icon }) => (
        <label
          key={type}
          title={FLOW_STARTS[type].label}
          className={`flex min-w-0 cursor-pointer flex-col items-center gap-1 rounded-control border px-1 py-2 text-center text-meta has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-action-ink ${
            value === type
              ? "border-action-ink bg-selected text-ink"
              : "border-transparent text-ink-muted hover:bg-raised"
          }`}
        >
          <input
            type="radio"
            name="start-kind"
            value={type}
            checked={value === type}
            className="sr-only"
            onChange={() => onChange(type)}
          />
          <Icon aria-hidden="true" size={16} />
          <span className="min-w-0 break-words">{label}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** The How row's words for each kind: what starts the flow. */
const HOW_WORDS: Record<StartKind, string> = {
  manual: "By hand, or from another flow",
  event: "On an event",
  schedule: "On a schedule",
  webhook: "On a webhook",
  form: "On a form",
};

/** The one quiet line under the start form. */
const FIELDS_NOTE = "Dot = required. Later steps read each field as trigger · name.";

/** What a start gives its steps, said once under the cards. */
const givesOf = (type: string) =>
  type === "schedule"
    ? "Gives scheduled_for: the time the run was due, even when it started late."
    : `Gives: ${FLOW_STARTS[type as StartKind].gives.replace(/`/g, "")}`;

/**
 * The form people will get, drawn by the same `SchemaForm` that Start and Test run draw, over the
 * schema the builder writes. It is a picture of that form: nothing can be sent from here.
 */
export function StartPreview({
  flow,
  schema,
  heading = true,
}: {
  flow: string;
  schema: JsonSchema | undefined;
  /** Off where a dialog's title already says what it is. */
  heading?: boolean;
}) {
  const empty = schema === undefined || Object.keys(schema.properties ?? {}).length === 0;
  return (
    <section
      aria-label={`Preview of the form of ${flow || "this flow"}`}
      className="flex min-w-0 flex-col gap-2 rounded-control border border-line bg-canvas p-3"
    >
      {heading ? <Heading>{`Preview · start ${flow}`.trim()}</Heading> : null}
      {empty ? (
        <p className="m-0 text-body-sm text-ink-muted">
          Nothing is asked yet: it takes any object. Add a field to see the form.
        </p>
      ) : (
        // Drawn again when the schema changes: the form holds its own values.
        <SchemaForm
          key={JSON.stringify(schema)}
          schema={schema}
          json={false}
          disabled
          onSubmit={() => undefined}
          submitLabel="Start"
        />
      )}
    </section>
  );
}

/** The fields an event's payload has, from its schema. */
function EventPayload({
  event,
  contracts,
  loading,
}: {
  event: string | undefined;
  contracts: FlowContracts | undefined;
  loading: boolean;
}) {
  if (!event) return null;
  const schema = contracts?.events?.find((one) => one.name === event)?.payload;
  const type = schemaToScopeType(schema);
  if (!contracts) {
    return (
      <p className="m-0 text-meta text-ink-muted" role="status">
        {loading ? "Reading the event's fields…" : "The event's fields could not be read."}
      </p>
    );
  }
  const fields = type.kind === "object" ? Object.entries(type.fields) : [];
  if (fields.length === 0) {
    return (
      <p className="m-0 text-meta text-ink-muted">
        No fields declared. The filter and the steps after it are not checked against this event.
      </p>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Heading>What the event carries</Heading>
      <dl className="m-0 flex min-w-0 flex-col rounded-control border border-line bg-surface">
        {fields.map(([name, field]) => (
          <div
            key={name}
            className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 border-b border-line px-2 py-1.5 last:border-b-0"
          >
            <dt className="min-w-0 break-all font-mono text-body-sm">event.payload.{name}</dt>
            <dd className="m-0 text-meta text-ink-muted">
              {typeWord(field.type)}
              {field.optional ? ", when there is one" : ""}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const CELL: Record<Sends, { text: string; tone: string }> = {
  sent: { text: "sent", tone: "text-success" },
  "when present": { text: "when present", tone: "text-ink-muted" },
  missing: { text: "missing", tone: "text-danger" },
  "not declared": { text: "not declared", tone: "text-ink-subtle" },
};

/**
 * What each start of the flow sends. A later step can rely on a field only if every start sends
 * it; a field one start lacks is marked, with the start and the steps that read it. It explains,
 * and offers no fix: the field is added in the builder above.
 */
export function StartSends({
  body,
  context,
  onStep,
}: {
  body: Pick<FlowBody, "nodes" | "edges">;
  context: SchemaContext;
  onStep?: ((step: string) => void) | undefined;
}) {
  const table = useMemo(() => {
    try {
      return startsTable(body, context);
    } catch {
      return undefined;
    }
  }, [body, context]);
  if (!table) return null;
  return (
    <section aria-label="What each start sends" className="flex min-w-0 flex-col gap-2">
      <Heading>What each start sends</Heading>
      {table.rows.length === 0 ? (
        <p className="m-0 text-meta text-ink-muted">
          No start declares a field, and no step reads one.
        </p>
      ) : (
        <div className="min-w-0 overflow-x-auto rounded-control border border-line bg-surface">
          {/* table-allowed: a matrix of starts against fields, with row headers and a note in each row, not a list of records. */}
          <table className="w-full border-collapse text-body-sm">
            <thead>
              <tr className="text-left text-meta text-ink-muted">
                <th scope="col" className="px-2 py-1.5 font-normal">
                  field
                </th>
                {table.starts.map((start) => (
                  <th
                    key={start.id}
                    scope="col"
                    className="whitespace-nowrap px-2 py-1.5 font-normal"
                  >
                    <span className="break-all">{start.id}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row) => (
                <tr key={row.field} className="border-t border-line align-top">
                  <th scope="row" className="min-w-0 px-2 py-1.5 text-left font-mono font-normal">
                    <span className="break-all">{row.field}</span>
                    {row.missing.length > 0 ? (
                      <span className="mt-0.5 block font-sans text-meta text-danger">
                        Not sent by {row.missing.join(", ")}.
                        {row.readers.length > 0 ? " Read by " : ""}
                        {row.readers.map((step, at) => (
                          <span key={step}>
                            {at > 0 ? ", " : ""}
                            <button
                              type="button"
                              className="cursor-pointer border-0 bg-transparent p-0 font-mono text-meta text-action underline"
                              onClick={() => onStep?.(step)}
                            >
                              {step}
                            </button>
                          </span>
                        ))}
                        {row.readers.length > 0 ? "." : ""}
                      </span>
                    ) : null}
                  </th>
                  {row.cells.map((cell, at) => (
                    <td
                      // biome-ignore lint/suspicious/noArrayIndexKey: one cell for each start, in order
                      key={at}
                      className={`whitespace-nowrap px-2 py-1.5 ${CELL[cell].tone}`}
                    >
                      {cell === "sent" ? (
                        <Check aria-label="sent" size={14} />
                      ) : cell === "not declared" ? (
                        <Minus aria-label="not declared" size={14} />
                      ) : (
                        CELL[cell].text
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="m-0 text-meta text-ink-muted">
        Later steps can rely on a field only if every start sends it.
      </p>
    </section>
  );
}

export interface StartPanelProps {
  /** The start's step. */
  id: string;
  /** The flow's path, for the preview's heading. */
  flow: string;
  trigger: StartSettings;
  onChange: (trigger: StartSettings) => void;
  root: string;
  nodes: Record<string, unknown>;
  edges: unknown[];
  context: SchemaContext;
  contracts: FlowContracts | undefined;
  contractsLoading: boolean;
  eventOptions: Option[];
  webhookSources: Option[];
  pollSources: Option[];
  secrets: Option[];
  /** What each kind of this start held, so that switching back restores it. */
  shelf: Map<string, StartSettings>;
  /** Where text that is not a schema yet is kept while another step is open, by what it is for. */
  unsaved: Map<string, string>;
  /** The start was added from the palette: a schedule gets the local time zone. */
  isNew: boolean;
  onStep?: (step: string) => void;
  /** The workspace's tables, for a field that is a row of one. */
  tables?: Option[] | undefined;
  tablesLoading?: boolean;
  /**
   * A field of the start renamed: the start takes `trigger`, and every step that reads the field
   * reads it by its new name, as one change. Without it the field is renamed alone.
   */
  onRenameField?: (trigger: StartSettings, from: string, to: string) => void;
}

/** The section of a start's form: its heading, Preview, and the list of fields. */
function StartForm({
  flow,
  schema,
  children,
}: {
  flow: string;
  schema: JsonSchema | undefined;
  children: ReactNode;
}) {
  const [preview, setPreview] = useState(false);
  return (
    <section aria-label="Start form" className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
        <h3 className={HEADING}>Start form</h3>
        <button
          type="button"
          onClick={() => setPreview(true)}
          className="inline-flex cursor-pointer items-center gap-1 rounded-inner bg-transparent px-1 text-body-sm text-action hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        >
          Preview
          <ExternalLink size={14} aria-hidden />
        </button>
      </div>
      {children}
      <Dialog
        open={preview}
        onClose={() => setPreview(false)}
        title={`Preview · start ${flow}`.trim()}
        size="sheet"
      >
        <StartPreview flow={flow} schema={schema} heading={false} />
      </Dialog>
    </section>
  );
}

/** The part of a start's panel that every start has, wherever the flow editor draws it. */
export function StartPanel(props: StartPanelProps) {
  const { id, trigger, onChange, shelf, unsaved } = props;
  const type = trigger.type;
  const put = (change: Record<string, unknown>) => {
    const next: Record<string, unknown> = { ...trigger, ...change };
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    onChange(next as StartSettings);
  };
  const kept = (which: string) => ({
    get: () => unsaved.get(`${id}:${which}`),
    set: (text: string | undefined) =>
      text === undefined ? unsaved.delete(`${id}:${which}`) : unsaved.set(`${id}:${which}`, text),
  });
  const [noShape, setNoShape] = useState(() => (trigger as { body?: unknown }).body === undefined);
  // How it starts is a row; a start just added opens it, to choose.
  const [how, setHow] = useState(props.isNew);
  const HowIcon = KINDS.find((one) => one.type === type)?.icon ?? Hand;
  const tables = props.tablesLoading ? undefined : (props.tables ?? []);
  const manualInput = (trigger as { input?: Record<string, unknown> }).input;
  const previewSchema =
    type === "manual"
      ? manualInput
      : type === "form"
        ? formInputSchema((trigger as unknown as { fields: never[] }).fields)
        : undefined;
  const body = useMemo(
    () => ({ nodes: props.nodes, edges: props.edges }) as unknown as FlowBody,
    [props.nodes, props.edges],
  );
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-2">
        <DrawerRow
          label="How"
          icon={<HowIcon size={14} aria-hidden />}
          value={HOW_WORDS[type as StartKind] ?? type}
          onOpen={() => setHow((was) => !was)}
          expanded={how}
        >
          {how ? (
            <>
              <StartKinds
                value={type}
                onChange={(next) =>
                  onChange(switchStart(shelf, trigger, next, () => freshFlowStart(next)))
                }
              />
              <p className="m-0 text-meta text-ink-muted">{givesOf(type)}</p>
            </>
          ) : null}
        </DrawerRow>
      </div>

      {type === "manual" ? (
        <StartForm flow={props.flow} schema={previewSchema as JsonSchema | undefined}>
          <InputSchemaField
            value={manualInput}
            kept={kept("input")}
            heading="The fields of the start form"
            tables={tables}
            renames={props.onRenameField !== undefined}
            note={FIELDS_NOTE}
            onChange={(input, change) => {
              const renamed = change?.renamed;
              if (renamed && props.onRenameField) {
                const next: Record<string, unknown> = { ...trigger, input };
                if (input === undefined) delete next.input;
                props.onRenameField(next as StartSettings, renamed.from, renamed.to);
              } else put({ input });
            }}
          />
        </StartForm>
      ) : null}

      {type === "form" ? (
        <div className="flex min-w-0 flex-col gap-3">
          <FormDesigner
            trigger={trigger as unknown as Parameters<typeof FormDesigner>[0]["trigger"]}
            onChange={(next) => onChange(next as unknown as StartSettings)}
            {...(props.onRenameField
              ? {
                  onRenamed: (next: unknown, from: string, to: string) =>
                    props.onRenameField?.(next as StartSettings, from, to),
                }
              : {})}
            fields={(children) => (
              <StartForm flow={props.flow} schema={previewSchema as JsonSchema | undefined}>
                {children}
              </StartForm>
            )}
          />
        </div>
      ) : null}

      {type === "webhook" ? (
        <div className="flex min-w-0 flex-col gap-3">
          <WebhookSettings
            trigger={trigger as unknown as Parameters<typeof WebhookSettings>[0]["trigger"]}
            sources={props.webhookSources}
            secrets={props.secrets}
            onChange={(next) => onChange(next as unknown as StartSettings)}
          />
          <Heading>What the body holds</Heading>
          <CheckboxField
            name="webhook-body-unknown"
            label="I do not know the shape"
            checked={noShape}
            onChange={(checked) => {
              setNoShape(checked);
              if (checked) put({ body: undefined });
              else put({ body: { type: "object", properties: {} } });
            }}
          />
          {noShape ? (
            <p className="m-0 text-meta text-ink-muted">
              The body is untyped, so nothing that reads it is checked. Declare its fields to have
              them completed and checked.
            </p>
          ) : (
            <InputSchemaField
              heading="Fields of the body"
              value={(trigger as { body?: Record<string, unknown> }).body}
              kept={kept("body")}
              onChange={(next) => put({ body: next ?? { type: "object", properties: {} } })}
            />
          )}
        </div>
      ) : null}

      {type === "schedule" ? (
        <div className="flex min-w-0 flex-col gap-4">
          <WhenFields
            root={props.root}
            value={trigger as { cron?: string; timezone?: string; overlap?: "allow" | "skip" }}
            readOnly={false}
            // One added from the palette is new; one that came with the flow, or was pasted, keeps its zone.
            fresh={props.isNew}
            overlapDefault="skip"
            change={(next) => put(next as Record<string, unknown>)}
          />
          {props.pollSources.length > 0 || (trigger as { source?: string }).source ? (
            <ComboboxField
              label="Trigger source (optional)"
              options={props.pollSources}
              value={(trigger as { source?: string }).source || undefined}
              hint="Each tick runs it, and the flow starts once for each thing it finds."
              onChange={(source) => put({ source: source || undefined })}
            />
          ) : null}
          <section aria-label="What the schedule gives" className="flex min-w-0 flex-col gap-2">
            <h3 className={HEADING}>Gives</h3>
            {(trigger as { source?: string }).source ? (
              <p className="m-0 text-meta text-ink-muted">
                Each thing the trigger source finds, as it gives it.
              </p>
            ) : (
              <GivesRows
                root={props.root}
                id={id}
                node={{ type: "trigger", trigger }}
                nodes={props.nodes as Record<string, Record<string, unknown>>}
                source="what a schedule always gives"
              />
            )}
          </section>
        </div>
      ) : null}

      {type === "event" ? (
        <div className="flex min-w-0 flex-col gap-3">
          <EventStartFields
            events={listenChoices(props.eventOptions)}
            event={(trigger as { event?: string }).event}
            filter={(trigger as { filter?: string }).filter}
            onEvent={(event) => put({ event })}
            onFilter={(filter) => put({ filter })}
            between={
              <EventPayload
                event={(trigger as { event?: string }).event}
                contracts={props.contracts}
                loading={props.contractsLoading}
              />
            }
          />
          <TagsField
            value={(trigger as { tags?: string[] }).tags}
            given="the event's payload"
            onChange={(tags) => put({ tags })}
          />
        </div>
      ) : null}

      <StartSends body={body} context={props.context} onStep={props.onStep} />
    </div>
  );
}
