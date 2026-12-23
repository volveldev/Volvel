// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RetentionSettings } from "./screens/Retention.tsx";
import { answer, pressWhenOn, show } from "./testing.tsx";

const base = "/tenants/t1";
let sent: unknown[];
/** While it is set, a save's answer waits for it. */
let held: Promise<void> | undefined;

const policy = (runsDays: number | null, assistantDays: number | null = null) => ({
  runsDays,
  eventsDays: null,
  refusalsDays: null,
  figuresDays: null,
  auditDays: null,
  assistantDays,
  effective: {
    runsDays: runsDays ?? 30,
    eventsDays: 30,
    refusalsDays: 7,
    auditDays: 400,
    figuresDays: 90,
    assistantDays: assistantDays ?? 90,
  },
  defaults: {
    runsDays: 30,
    eventsDays: 30,
    refusalsDays: 7,
    auditDays: 400,
    figuresDays: 90,
    assistantDays: 90,
  },
  bounds: {
    runsDays: { min: 1, max: 3650 },
    eventsDays: { min: 1, max: 3650 },
    refusalsDays: { min: 1, max: 3650 },
    figuresDays: { min: 1, max: 3650 },
    auditDays: { min: 90, max: 3650 },
    assistantDays: { min: 1, max: 3650 },
  },
});

beforeEach(() => {
  sent = [];
  held = undefined;
  let current = policy(null);
  vi.stubGlobal("fetch", async (_address: string, init: RequestInit = {}) => {
    if (init.method === "PUT") {
      const body = JSON.parse(init.body as string);
      sent.push(body);
      current = policy(
        body.runsDays === undefined ? current.runsDays : body.runsDays,
        body.assistantDays === undefined ? current.assistantDays : body.assistantDays,
      );
      await held;
    }
    return Response.json(current);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("each kind shows the instance's default, and only what changed is sent", async () => {
  show(<RetentionSettings base={base} />);
  const runs = (await screen.findByLabelText(/Runs \(days\)/)) as HTMLInputElement;
  expect(runs.placeholder).toBe("30, the instance's default");
  expect(screen.getByText(/Now 400 days\./)).toBeTruthy();
  // Nothing differs, so there is nothing to save.
  expect(screen.queryByRole("region", { name: "Unsaved changes" })).toBeNull();

  // Longer than now: nothing is removed, so nothing is asked.
  fireEvent.change(runs, { target: { value: "90" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent).toEqual([{ runsDays: 90 }]));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("#261: assistant conversations have their own period, with the default, and clear back to it", async () => {
  show(<RetentionSettings base={base} />);
  const field = (await screen.findByLabelText(
    /Assistant conversations \(days\)/,
  )) as HTMLInputElement;
  expect(field.placeholder).toBe("90, the instance's default");
  expect(
    screen.getByText(/conversations with the assistant, kept after their last message/),
  ).toBeTruthy();
  // The page's description names them among what is removed within minutes (POLISH-009).
  expect(
    screen.getByText(/figures and assistant conversations older than their period/),
  ).toBeTruthy();

  fireEvent.change(field, { target: { value: "365" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent).toEqual([{ assistantDays: 365 }]));
  await waitFor(() => expect(field.value).toBe("365"));

  // Back to the default, which is shorter: asked first, naming the kind.
  fireEvent.change(field, { target: { value: "" } });
  await pressWhenOn(() => screen.getByRole("button", { name: "Save" }));
  const said = await answer("Save and remove older history");
  expect(said).toContain("Keep assistant conversations for less time?");
  expect(said).toContain("Assistant conversations: from 365 days to 90.");
  await waitFor(() => expect(sent).toEqual([{ assistantDays: 365 }, { assistantDays: null }]));
  await waitFor(() => expect(field.value).toBe(""));
});

test("a shorter period asks first, naming each kind with its old and new days", async () => {
  show(<RetentionSettings base={base} />);
  fireEvent.change(await screen.findByLabelText(/Runs \(days\)/), { target: { value: "7" } });
  fireEvent.change(screen.getByLabelText(/Events \(days\)/), { target: { value: "60" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  const said = await answer("Cancel");
  expect(said).toContain("Keep runs for less time?");
  expect(said).toContain("Runs: from 30 days to 7.");
  // Events get longer: they are not among what is shortened.
  expect(said).not.toContain("Events");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(sent).toEqual([]);

  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await answer("Save and remove older history");
  await waitFor(() => expect(sent).toEqual([{ runsDays: 7, eventsDays: 60 }]));
});

test("emptying a field that is longer than the default asks too", async () => {
  show(<RetentionSettings base={base} />);
  const runs = (await screen.findByLabelText(/Runs \(days\)/)) as HTMLInputElement;
  fireEvent.change(runs, { target: { value: "90" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent).toEqual([{ runsDays: 90 }]));
  await waitFor(() => expect(runs.value).toBe("90"));
  fireEvent.change(runs, { target: { value: "" } });
  await pressWhenOn(() => screen.getByRole("button", { name: "Save" }));
  expect(await answer("Save and remove older history")).toContain("Runs: from 90 days to 30.");
  await waitFor(() => expect(sent).toEqual([{ runsDays: 90 }, { runsDays: null }]));
});

test("what is typed while a save is under way stays, and Save is offered for it", async () => {
  show(<RetentionSettings base={base} />);
  const runs = (await screen.findByLabelText(/Runs \(days\)/)) as HTMLInputElement;
  const events = screen.getByLabelText(/Events \(days\)/) as HTMLInputElement;
  let answered: () => void = () => {};
  held = new Promise((done) => {
    answered = done;
  });
  fireEvent.change(runs, { target: { value: "90" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent).toEqual([{ runsDays: 90 }]));
  // One field changed again, and another for the first time.
  fireEvent.change(runs, { target: { value: "120" } });
  fireEvent.change(events, { target: { value: "45" } });
  answered();
  await screen.findByText("Retention saved.");
  expect(runs.value).toBe("120");
  expect(events.value).toBe("45");
  await pressWhenOn(() => screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent).toEqual([{ runsDays: 90 }, { runsDays: 120, eventsDays: 45 }]));
});

test("a period outside the bounds is refused before anything is sent", async () => {
  show(<RetentionSettings base={base} />);
  fireEvent.change(await screen.findByLabelText(/Audit log \(days\)/), {
    target: { value: "30" },
  });
  expect(screen.getByText("A whole number of days from 90 to 3650.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(sent).toEqual([]);
});

test("GOV-11: shortening the audit log says it also deletes the files that rows replaced or were deleted with", async () => {
  show(<RetentionSettings base={base} />);
  expect(await screen.findByText(/Files that rows replaced or were deleted with/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/Audit log \(days\)/), { target: { value: "120" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  const said = await answer("Cancel");
  expect(said).toContain("Audit log: from 400 days to 120.");
  expect(said).toContain("files that rows replaced, or were deleted with");
  // Another kind shortened does not say it.
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.change(screen.getByLabelText(/Audit log \(days\)/), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText(/Runs \(days\)/), { target: { value: "7" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await answer("Cancel")).not.toContain("files that rows replaced");
});

test("GOV-26: the audit log is said apart: entries hide at once, leave with their month, and come back if the period is lengthened", async () => {
  show(<RetentionSettings base={base} />);
  const page = await screen.findByText(/Who changed what/);
  expect(page.textContent).toContain("leave with their month");
  expect(page.textContent).toContain("hidden");
  // Shortened alone, it is not said to be removed within minutes.
  fireEvent.change(screen.getByLabelText(/Audit log \(days\)/), { target: { value: "120" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  const alone = await answer("Cancel");
  expect(alone).not.toContain("within minutes");
  expect(alone).toContain("stop showing at once");
  expect(alone).toContain("with their month");
  expect(alone).toContain("lengthen");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // With another kind, the other kind is still said to go within minutes.
  fireEvent.change(screen.getByLabelText(/Runs \(days\)/), { target: { value: "7" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  const both = await answer("Cancel");
  expect(both).toContain("Runs older than that are removed within minutes of saving");
  expect(both).toContain("stop showing at once");
});

test("a member who may not change retention sees it, told so, and cannot edit it (GOV-37)", async () => {
  vi.stubGlobal("fetch", async (address: string) => {
    if (address.endsWith("/me"))
      return Response.json({
        principal: { type: "member", id: "m1", name: "Rae", email: null },
        instancePermissions: [],
        tenants: [],
      });
    if (address.includes("/access/member/m1"))
      return Response.json({
        principal: {},
        sources: [],
        permissions: [{ permission: "tenant:read" }],
      });
    return Response.json(policy(null));
  });
  show(<RetentionSettings base={base} />);
  await screen.findByText(/You can see how long this tenant's history is kept, not change it/);
  const runs = screen.getByLabelText(/Runs \(days\)/) as HTMLInputElement;
  expect((runs.closest("fieldset") as HTMLFieldSetElement).disabled).toBe(true);
});

test("Save with a number of days that is not allowed goes to that field", async () => {
  show(<RetentionSettings base={base} />);
  const field = await screen.findByRole("textbox", { name: "Assistant conversations (days)" });
  fireEvent.change(field, { target: { value: "0" } });
  const press = screen.getByRole("button", { name: "Save" });
  press.focus();
  fireEvent.click(press);
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect(sent).toEqual([]);
});
