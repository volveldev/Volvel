import { useQuery } from "@volvel/app";
import { Badge, Button, DateStepper, EmptyState, Notice, useToast } from "@volvel/ui";
import { TriangleAlert } from "@volvel/ui/icons";
import { useCallback, useMemo, useState } from "react";
import {
  type Appointment,
  Appointments,
  attempt,
  type Client,
  Clients,
  clock,
  dayRange,
  Loading,
  NotRead,
  nextMoves,
  type Pet,
  Pets,
  StatusBadge,
  todayIso,
  useEvery,
  useQueryOf,
} from "./shared.tsx";

/** The columns of the board, in the order a visit moves through them. */
const COLUMNS = [
  { status: "booked", title: "Booked" },
  { status: "checked_in", title: "Checked in" },
  { status: "in_exam", title: "In exam" },
  { status: "done", title: "Done" },
] as const;

/**
 * The day at one clinic: every visit by where it stands, with the next steps
 * on each. Refreshes itself every half minute while the page is in view.
 */
export function Board({
  clinic,
  onOpenClient,
}: {
  /** The clinic's row ID: a visit points to it. */
  clinic: string;
  onOpenClient: (code: string) => void;
}) {
  const [date, setDate] = useState(todayIso);
  const visits = useQueryOf(`${clinic} ${date}`, () =>
    Appointments().find({
      filter: { and: [{ column: "clinic", value: clinic }, dayRange(date)] },
      sort: ["starts_at"],
      limit: 500,
    }),
  );
  const items = visits.data ?? [];
  const petIds = useMemo(() => [...new Set(items.map((visit) => visit.pet))].sort(), [items]);
  const pets = useQuery(
    () =>
      petIds.length === 0
        ? Promise.resolve([] as Pet[])
        : Pets().find({ filter: { column: "id", op: "in", value: petIds }, limit: 500 }),
    [petIds.join(",")],
  );
  const petById = useMemo(
    () => new Map((pets.data ?? []).map((pet) => [pet.id, pet])),
    [pets.data],
  );
  // A visit points to its client: their code is read with the day's clients. A client of another
  // clinic, whose row this desk may not read, has no code to show.
  const clientIds = useMemo(() => [...new Set(items.map((visit) => visit.client))].sort(), [items]);
  const clients = useQuery(
    () =>
      clientIds.length === 0
        ? Promise.resolve([] as Client[])
        : Clients().find({ filter: { column: "id", op: "in", value: clientIds }, limit: 500 }),
    [clientIds.join(",")],
  );
  const codeOf = useMemo(
    () => new Map((clients.data ?? []).map((client) => [client.id, client.code])),
    [clients.data],
  );
  const reload = useCallback(() => visits.reload(), [visits.reload]);
  useEvery(30_000, reload);

  const now = Date.now();
  const late = items.filter(
    (visit) => visit.status === "booked" && new Date(visit.starts_at).getTime() < now,
  );
  const closed = items.filter(
    (visit) => visit.status === "no_show" || visit.status === "cancelled",
  );
  const isToday = date === todayIso();

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <DateStepper value={date} onChange={setDate} label="The day shown" locale="en-US" />
        {/* Nothing is counted for a day that was not read. */}
        {visits.data ? <Summary items={items} late={late.length} /> : null}
      </div>

      {visits.error ? (
        <NotRead what="The day's visits" error={visits.error} again={visits.reload} />
      ) : null}
      {/* Without this, a pet with an alert looks like a pet without one. */}
      {pets.error ? (
        <NotRead
          what="The pets"
          but="Their names and alerts are missing here."
          error={pets.error}
          again={pets.reload}
        />
      ) : null}
      {late.length > 0 && isToday ? (
        <Notice tone="attention">
          {late.length === 1 ? "One patient is" : `${late.length} patients are`} late:{" "}
          {late
            .map(
              (visit) =>
                `${petById.get(visit.pet)?.name ?? visit.number} (${clock(visit.starts_at)})`,
            )
            .join(", ")}
          . Check them in, or mark a no-show.
        </Notice>
      ) : null}

      {!visits.data ? (
        visits.error ? null : (
          <Loading what="the day's visits" />
        )
      ) : items.length === 0 ? (
        <EmptyState title="No visits this day">Book one from the Book tab.</EmptyState>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {COLUMNS.map((column) => {
            const here = items.filter((visit) => visit.status === column.status);
            return (
              <section
                key={column.status}
                aria-label={column.title}
                className="flex min-w-0 flex-col gap-2 rounded-panel bg-sunken p-2"
              >
                <h2 className="m-0 flex items-center justify-between px-1.5 pt-1 text-label text-ink-muted uppercase">
                  {column.title}
                  <span className="font-mono">{here.length}</span>
                </h2>
                {here.length === 0 ? (
                  <p className="m-0 px-1.5 pb-2 text-meta text-ink-subtle">Nobody.</p>
                ) : (
                  here.map((visit) => (
                    <VisitCard
                      key={visit.id}
                      visit={visit}
                      pet={petById.get(visit.pet)}
                      clientCode={codeOf.get(visit.client)}
                      late={late.includes(visit)}
                      onChanged={reload}
                      onOpenClient={onOpenClient}
                    />
                  ))
                )}
              </section>
            );
          })}
        </div>
      )}

      {closed.length > 0 ? (
        <details className="rounded-panel border border-line bg-surface">
          <summary className="cursor-pointer px-4 py-2.5 font-medium">
            No-shows and cancellations ({closed.length})
          </summary>
          <div className="grid gap-2 p-3 md:grid-cols-2 xl:grid-cols-3">
            {closed.map((visit) => (
              <VisitCard
                key={visit.id}
                visit={visit}
                pet={petById.get(visit.pet)}
                clientCode={codeOf.get(visit.client)}
                late={false}
                onChanged={reload}
                onOpenClient={onOpenClient}
              />
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
}

function Summary({ items, late }: { items: Appointment[]; late: number }) {
  const done = items.filter((visit) => visit.status === "done").length;
  const open = items.filter((visit) =>
    ["booked", "checked_in", "in_exam"].includes(visit.status),
  ).length;
  return (
    <dl className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-meta text-ink-muted">
      <div className="flex gap-1">
        <dt>Visits</dt>
        <dd className="m-0 font-mono text-ink">{items.length}</dd>
      </div>
      <div className="flex gap-1">
        <dt>Still to see</dt>
        <dd className="m-0 font-mono text-ink">{open}</dd>
      </div>
      <div className="flex gap-1">
        <dt>Seen</dt>
        <dd className="m-0 font-mono text-ink">{done}</dd>
      </div>
      {late > 0 ? (
        <div className="flex gap-1 text-attention">
          <dt>Late</dt>
          <dd className="m-0 font-mono">{late}</dd>
        </div>
      ) : null}
    </dl>
  );
}

function VisitCard({
  visit,
  pet,
  clientCode,
  late,
  onChanged,
  onOpenClient,
}: {
  visit: Appointment;
  pet: Pet | undefined;
  clientCode: string | undefined;
  late: boolean;
  onChanged: () => void;
  onOpenClient: (code: string) => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<string>();
  // A visit points to its pet: its name is the pet's, read with the day's pets.
  const name = pet?.name ?? visit.number;
  const move = async (status: string, label: string) => {
    setBusy(status);
    setProblem(undefined);
    const result = await attempt("appointments/set-status", { appointment: visit.id, status });
    setBusy(undefined);
    if (!result.ok) {
      setProblem(result.message);
      return;
    }
    toast.success(`${name}: ${label.toLowerCase()}.`);
    onChanged();
  };
  return (
    <article
      aria-label={`${clock(visit.starts_at)} ${name}`}
      className={`flex flex-col gap-2 rounded-control border bg-surface p-3 ${
        late ? "border-attention" : "border-line"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <span className="font-mono text-telemetry text-ink-muted">
            {clock(visit.starts_at)} · {visit.minutes} min
          </span>
          <span className="truncate font-semibold">
            {name}
            <span className="font-normal text-ink-muted"> · {pet?.species ?? "—"}</span>
          </span>
        </div>
        {late ? <Badge tone="attention">Late</Badge> : <StatusBadge status={visit.status} />}
      </div>
      <div className="flex flex-col gap-0.5 text-meta text-ink-muted">
        <span>
          {visit.reason}
          {visit.vet ? ` · ${visit.vet}` : ""}
        </span>
        {clientCode ? (
          <button
            type="button"
            onClick={() => onOpenClient(clientCode)}
            className="self-start p-0 font-mono text-action underline-offset-2 hover:underline"
          >
            {clientCode}
          </button>
        ) : null}
      </div>
      {pet?.alert ? (
        <p
          className="m-0 rounded-control bg-danger-soft px-2 py-1 text-meta text-danger"
          role="note"
        >
          <TriangleAlert aria-hidden="true" size={13} className="mr-1 inline align-[-2px]" />
          {pet.alert}
        </p>
      ) : null}
      {visit.notes ? <p className="m-0 text-meta text-ink-subtle">{visit.notes}</p> : null}
      {problem ? (
        <p className="m-0 text-meta text-danger" role="alert">
          {problem}
        </p>
      ) : null}
      {nextMoves(visit.status).length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {nextMoves(visit.status).map((next) => (
            <Button
              key={next.status}
              size="small"
              variant={
                next.tone === "primary"
                  ? "primary"
                  : next.tone === "danger"
                    ? "danger"
                    : "secondary"
              }
              disabled={busy !== undefined}
              onClick={() => move(next.status, next.label)}
            >
              {busy === next.status ? "…" : next.label}
            </Button>
          ))}
        </div>
      ) : null}
    </article>
  );
}
