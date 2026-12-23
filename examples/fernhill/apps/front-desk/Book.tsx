import { HelpPanel, runScript, useQuery } from "@volvel/app";
import {
  Button,
  DateStepper,
  Notice,
  NumberField,
  SelectField,
  TextAreaField,
  useToast,
} from "@volvel/ui";
import { TriangleAlert } from "@volvel/ui/icons";
import { useState } from "react";
import type { Reason } from "../../src/constants.ts";
import { ClientSearch } from "./Clients.tsx";
import {
  Appointments,
  attempt,
  type Client,
  Clients,
  clock,
  day,
  dayRange,
  Loading,
  messageOf,
  NotRead,
  Panel,
  Pets,
  REASONS,
  todayIso,
  useQueryOf,
  VISIT_MINUTES,
} from "./shared.tsx";

interface FreeTimes {
  closed: boolean;
  times: { starts_at: string; local: string }[];
}

/**
 * Books a visit. The free times come from `appointments/free-times`, so only a
 * time the booking script will accept is offered; if someone takes it first,
 * the script's refusal is shown as it gave it.
 */
export function Book({
  clinic,
  clinicOptions,
  clientCode,
  onBooked,
}: {
  clinic: string;
  /** Each clinic by its code (what the scripts take), its name, and its row's ID (what a visit points to). */
  clinicOptions: { value: string; label: string; id: string }[];
  clientCode?: string | undefined;
  onBooked: (number: string, clientCode: string) => void;
}) {
  const toast = useToast();
  const [client, setClient] = useState<string | undefined>(clientCode);
  const [pet, setPet] = useState("");
  const [where, setWhere] = useState(clinic);
  const [date, setDate] = useState(todayIso);
  const [reason, setReason] = useState<Reason>("Checkup");
  const [minutes, setMinutes] = useState<number | undefined>(VISIT_MINUTES.Checkup);
  const [vet, setVet] = useState("");
  const [slot, setSlot] = useState<string>();
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  const owner = useQueryOf(client ?? "", async () =>
    client
      ? ((await Clients().find({ filter: { column: "code", value: client }, limit: 1 }))[0] ?? null)
      : null,
  );
  // A pet points to its owner's row.
  const ownerId = owner.data?.id;
  const pets = useQueryOf(ownerId ?? "", async () =>
    ownerId ? Pets().find({ filter: { column: "client", value: ownerId }, sort: ["name"] }) : [],
  );
  // A visit points to its clinic's row; the scripts take the clinic's code.
  const whereId = clinicOptions.find((one) => one.value === where)?.id ?? "";
  // The vets who have seen patients at this clinic lately, to choose from.
  const vets = useQuery(
    async () =>
      whereId
        ? (
            await Appointments().aggregate({
              group: ["vet"],
              filter: { column: "clinic", value: whereId },
              limit: 20,
            })
          ).items
            .map((item) => item.by.vet)
            .filter((name): name is string => typeof name === "string" && name.length > 0)
            .sort()
        : [],
    [whereId],
  );
  const free = useQueryOf<FreeTimes>(JSON.stringify([where, date, minutes, vet]), () =>
    minutes
      ? runScript<FreeTimes>("appointments/free-times", {
          clinic: where,
          date,
          minutes,
          ...(vet ? { vet } : {}),
        })
      : Promise.resolve({ closed: false, times: [] }),
  );
  const sameDay = useQueryOf(`${whereId} ${date}`, async () =>
    whereId
      ? Appointments().find({
          filter: {
            and: [
              { column: "clinic", value: whereId },
              dayRange(date),
              { column: "status", op: "in", value: ["booked", "checked_in", "in_exam"] },
            ],
          },
          sort: ["starts_at"],
          limit: 200,
        })
      : [],
  );

  const choose = (chosen: Client) => {
    setClient(chosen.code);
    setPet("");
    setProblem(undefined);
  };
  const ready = client && pet && slot && minutes && reason;

  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    setProblem(undefined);
    const result = await attempt<{ number: string; starts_at: string }>("appointments/book", {
      pet,
      clinic: where,
      starts_at: slot,
      minutes,
      reason,
      ...(vet ? { vet } : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
    });
    setBusy(false);
    if (!result.ok) {
      setProblem(result.message);
      setSlot(undefined);
      free.reload();
      return;
    }
    toast.success(
      `Booked ${result.output.number} for ${day(date)} at ${clock(result.output.starts_at)}.`,
    );
    sameDay.reload();
    onBooked(result.output.number, client);
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_minmax(16rem,20rem)]">
      <Panel title="Book a visit">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {/* The handbook's page on booking, beside the form. Nothing is drawn for someone who may not read it. */}
          <div>
            <HelpPanel topic="desk-booking">How to book</HelpPanel>
          </div>
          {client && owner.data ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-sunken px-3 py-2">
              <span>
                <span className="font-medium">{owner.data.name}</span>{" "}
                <span className="font-mono text-meta text-ink-muted">
                  {owner.data.code} · {owner.data.phone}
                </span>
              </span>
              <Button size="small" variant="quiet" onClick={() => setClient(undefined)}>
                Change
              </Button>
            </div>
          ) : (
            <ClientSearch label="Who is it for?" onChoose={choose} />
          )}

          {client && owner.error ? (
            <NotRead what="The client" error={owner.error} again={owner.reload} />
          ) : client && owner.data === null ? (
            <Notice tone="attention">No client has the code {client}. Search for one above.</Notice>
          ) : client && ownerId ? (
            pets.error ? (
              <NotRead what="The pets" error={pets.error} again={pets.reload} />
            ) : !pets.data ? (
              <Loading what="the client's pets" lines={2} />
            ) : pets.data.length === 0 ? (
              <Notice tone="attention">
                This client has no pets on file. Add one before booking.
              </Notice>
            ) : (
              <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
                <legend className="mb-1 font-medium">Which pet?</legend>
                <div className="flex flex-wrap gap-2">
                  {pets.data.map((one) => (
                    <label
                      key={one.id}
                      className={`flex cursor-pointer items-center gap-2 rounded-control border px-3 py-2 ${
                        pet === one.id ? "border-action bg-action-soft" : "border-line"
                      }`}
                    >
                      <input
                        type="radio"
                        name="pet"
                        value={one.id}
                        checked={pet === one.id}
                        onChange={() => setPet(one.id)}
                      />
                      <span>
                        {one.name} <span className="text-ink-muted">· {one.species}</span>
                      </span>
                      {one.alert ? (
                        <span className="inline-flex items-center gap-1 text-meta text-danger">
                          <TriangleAlert aria-hidden="true" size={13} />
                          {one.alert}
                        </span>
                      ) : null}
                    </label>
                  ))}
                </div>
              </fieldset>
            )
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField
              name="clinic"
              label="Clinic"
              value={where}
              options={clinicOptions}
              onChange={(value) => {
                setWhere(value);
                setSlot(undefined);
              }}
            />
            <SelectField
              name="reason"
              label="Reason"
              value={reason}
              options={REASONS.map((value) => ({ value, label: value }))}
              onChange={(value) => {
                setReason(value as Reason);
                setMinutes(VISIT_MINUTES[value as Reason]);
                setSlot(undefined);
              }}
            />
            <NumberField
              name="minutes"
              label="Minutes"
              hint="What the reason usually takes. Change it for a longer visit."
              value={minutes}
              min={10}
              max={240}
              step={5}
              onChange={(value) => {
                setMinutes(value);
                setSlot(undefined);
              }}
            />
            <SelectField
              name="vet"
              label="Vet"
              value={vet}
              {...(vets.error
                ? { hint: "The vets could not be read, so none is named here." }
                : {})}
              options={[
                { value: "", label: "Any vet" },
                ...(vets.data ?? []).map((name) => ({ value: name, label: name })),
              ]}
              onChange={(value) => {
                setVet(value);
                setSlot(undefined);
              }}
            />
          </div>

          <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
            <legend className="mb-1 font-medium">When? Pacific time</legend>
            <DateStepper
              value={date}
              min={todayIso()}
              locale="en-US"
              label="The day of the visit"
              onChange={(value) => {
                setDate(value);
                setSlot(undefined);
              }}
            />
            {free.error ? (
              <Notice tone="danger">{messageOf(free.error)}</Notice>
            ) : !free.data ? (
              <Loading what="free times" lines={2} />
            ) : free.data.closed ? (
              <p className="m-0 text-ink-muted">The clinic is closed that day.</p>
            ) : free.data.times.length === 0 ? (
              <p className="m-0 text-ink-muted">No free time that day. Try the next one.</p>
            ) : (
              <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-5 lg:grid-cols-6">
                {free.data.times.map((time) => (
                  <button
                    key={time.starts_at}
                    type="button"
                    aria-pressed={slot === time.starts_at}
                    onClick={() => setSlot(time.starts_at)}
                    className={`rounded-control border px-2 py-1.5 font-mono text-meta ${
                      slot === time.starts_at
                        ? "border-action bg-action text-action-ink"
                        : "border-line bg-surface hover:bg-sunken"
                    }`}
                  >
                    {clock(time.starts_at)}
                  </button>
                ))}
              </div>
            )}
          </fieldset>

          <TextAreaField
            name="notes"
            label="Notes"
            value={notes}
            rows={2}
            maxLength={500}
            onChange={setNotes}
          />

          {problem ? (
            <Notice tone="danger">
              <strong>Not booked.</strong> {problem}
            </Notice>
          ) : null}
          <div className="flex justify-end">
            <Button type="submit" variant="primary" disabled={!ready || busy}>
              {busy ? "Booking…" : slot ? `Book for ${clock(slot)}` : "Choose a time"}
            </Button>
          </div>
        </form>
      </Panel>

      <Panel title={`Already booked, ${day(date)}`}>
        {sameDay.error ? (
          <NotRead what="The day's bookings" error={sameDay.error} again={sameDay.reload} />
        ) : sameDay.data ? (
          sameDay.data.length === 0 ? (
            <p className="m-0 text-ink-muted">The day is free.</p>
          ) : (
            <ul className="m-0 flex max-h-[28rem] list-none flex-col overflow-y-auto p-0">
              {sameDay.data.map((visit) => (
                <li
                  key={visit.id}
                  className="flex justify-between gap-2 border-line border-b py-1.5 text-meta last:border-b-0"
                >
                  <span className="font-mono">
                    {clock(visit.starts_at)}–
                    {clock(
                      new Date(
                        new Date(visit.starts_at).getTime() + visit.minutes * 60_000,
                      ).toISOString(),
                    )}
                  </span>
                  <span className="truncate text-ink-muted">{visit.vet ?? visit.number}</span>
                </li>
              ))}
            </ul>
          )
        ) : (
          <Loading what="the day's bookings" />
        )}
      </Panel>
    </div>
  );
}
