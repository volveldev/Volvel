// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PageWidget } from "@volvel/manifest";
import { ToastProvider } from "@volvel/ui";
import type { ActOutcome, Choice, WidgetViewProps } from "@volvel/widgets";
import { corePack } from "@volvel/widgets-core/views";
import { afterEach, describe, expect, test, vi } from "vitest";
import { FormView } from "../../widgets-core/views/form.tsx";
import { PageView } from "./PageView.tsx";
import {
  ActionError,
  type PageDataClient,
  type ViewEntry,
  type ViewRegistry,
  viewRegistry,
  type WireData,
} from "./types.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const col = (name: string, type: string, label: string, more: object = {}) => ({
  name,
  type,
  label,
  ...more,
});

const columns = [
  col("number", "text", "Number", { required: true }),
  col("client", "reference", "Client", { references: "clients", required: true }),
  col("total", "number", "Total", { format: { style: "currency", minorUnits: true } }),
  col("count", "integer", "Lines"),
  col("status", "enum", "Status", {
    values: [
      { value: "open", label: "Unpaid" },
      { value: "paid", label: "Paid" },
    ],
  }),
  col("issued", "date", "Issued"),
  col("sent", "timestamp", "Sent"),
  col("paid", "boolean", "Paid in full"),
  col("notes", "text", "Notes", { maxLength: 5000 }),
  col("tags", "enum_list", "Tags", {
    values: [{ value: "late" }, { value: "vip", label: "VIP" }],
  }),
  col("scan", "file", "Scan"),
  col("helpers", "reference", "Helpers", { references: "clients", multiple: true }),
];

const wire = (record: Record<string, unknown> | null): WireData =>
  ({ shape: "record", columns, record }) as unknown as WireData;

const widget = (config: object): PageWidget => ({
  id: "form",
  type: "core/form",
  title: "New invoice",
  at: { x: 0, y: 0, w: 6, h: 8 },
  data: { record: { source: { visual: { table: "invoices" } } } },
  config: config as never,
});

const everyField = columns.map((one) => ({ column: one.name }));

const CLIENTS: Choice[] = [
  { value: "c1", label: "Ada Lovelace" },
  { value: "c2", label: "Grace Hopper" },
  { value: "c3", label: "Alan Turing" },
];

type Act = NonNullable<WidgetViewProps["act"]>;

interface Setup {
  act: ReturnType<typeof vi.fn<Act>>;
  choices: ReturnType<typeof vi.fn<NonNullable<WidgetViewProps["choices"]>>>;
  onClose: ReturnType<typeof vi.fn>;
}

/** The page with the form on it, in a registry that gives the view what the host will: `act`, `choices` and a way to close. */
function draw(
  record: Record<string, unknown> | null,
  config: object,
  outcome: ActOutcome | (() => Promise<ActOutcome>) = { ok: true },
  options: {
    close?: boolean;
    building?: boolean;
    user?: { id: string; email?: string; name?: string; groups: string[] };
  } = {},
): Setup {
  const setup: Setup = {
    act: vi.fn<Act>(async () => (typeof outcome === "function" ? outcome() : outcome)),
    choices: vi.fn(async (_input, _column, search) =>
      CLIENTS.filter((one) => one.label.toLowerCase().includes(search.toLowerCase())),
    ),
    onClose: vi.fn(),
  };
  const definition = corePack.definitions.find((one) => one.type === "core/form");
  if (!definition) throw new Error("core/form has no definition");
  const registry: ViewRegistry = new Map<string, ViewEntry>([
    [
      "core/form",
      {
        definition,
        // biome-ignore lint/suspicious/noExplicitAny: the registry holds views of every widget's configuration
        View: (props: WidgetViewProps<any>) => (
          <FormView
            {...props}
            {...(options.building ? {} : { act: setup.act })}
            choices={setup.choices}
            {...(options.close ? { close: setup.onClose as () => void } : {})}
          />
        ),
      },
    ],
  ]);
  const client: PageDataClient = {
    // The frame treats `record: null` as empty and does not draw the view; until it learns that
    // a create form has none, a create form is given an empty record (see the report).
    read: async () => ({ inputs: { record: wire(record ?? {}) } }),
  };
  render(
    <PageView
      widgets={[widget(config)]}
      filters={[]}
      registry={registry}
      client={client}
      filterValues={{}}
      onFilterValues={() => {}}
      {...(options.user ? { user: options.user } : {})}
      {...(options.building
        ? {
            editing: {
              selected: undefined,
              onSelect: () => {},
              onChange: () => {},
              onRename: () => {},
            },
          }
        : {})}
    />,
  );
  return setup;
}

const create = { mode: "create", fields: everyField, submitLabel: "Create invoice" };
const ready = () => screen.findByRole("button", { name: /Create invoice|Save/ });
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("controls by column type", () => {
  test("each column gets the kit's control for its type", async () => {
    draw(null, create);
    await ready();
    expect((screen.getByLabelText(/Number/) as HTMLInputElement).type).toBe("text");
    expect((screen.getByLabelText(/Total/) as HTMLInputElement).type).toBe("text");
    expect((screen.getByLabelText(/Lines/) as HTMLInputElement).type).toBe("number");
    expect(screen.getAllByRole("button", { name: "Open calendar" })).toHaveLength(2);
    expect((screen.getByLabelText(/Paid in full/) as HTMLInputElement).type).toBe("checkbox");
    expect(screen.getByLabelText(/Notes/).tagName).toBe("TEXTAREA");
    const status = screen.getByLabelText(/Status/) as HTMLSelectElement;
    expect(status.tagName).toBe("SELECT");
    expect([...status.options].map((one) => one.text)).toEqual(["None", "Unpaid", "Paid"]);
    expect(screen.getByPlaceholderText("Search client")).toBeTruthy();
    // A several-choice column is a list to choose from, not a box to type "a,b" in (WID-10).
    expect(screen.queryByRole("textbox", { name: /Tags/ })).toBeNull();
    expect(screen.getByText("Tags")).toBeTruthy();
  });

  test("a file column is not a box to type in: it says where the file is added (WID-10)", async () => {
    draw(null, create);
    await ready();
    expect(screen.queryByRole("textbox", { name: /Scan/ })).toBeNull();
    expect(screen.getByText(/A file cannot be added in a form/)).toBeTruthy();
  });

  test("money is typed as dollars and sent as cents", async () => {
    const { act } = draw(null, create);
    await ready();
    type(/Number/, "INV-1");
    type(/Total/, "12.34");
    await pickClient("Ada");
    fireEvent.click(screen.getByRole("button", { name: "Create invoice" }));
    await waitFor(() => expect(act).toHaveBeenCalled());
    expect(act.mock.calls[0]?.[1]?.inputs).toMatchObject({ total: 1234 });
  });

  test("required fields carry an asterisk and the others nothing; labels and help come from the page", async () => {
    draw(null, {
      ...create,
      fields: [
        { column: "number", label: "Invoice number", help: "As printed on the paper." },
        { column: "notes" },
      ],
    });
    await ready();
    expect(screen.getByText("Invoice number")).toBeTruthy();
    expect(screen.getByText("As printed on the paper.")).toBeTruthy();
    const frame = (label: RegExp) => screen.getByLabelText(label).closest("[data-invalid], div");
    expect(frame(/Invoice number/)?.parentElement?.textContent).toContain("*");
    expect(screen.queryByText("optional")).toBeNull();
  });

  test("fields keep their order and sections", async () => {
    draw(null, {
      ...create,
      fields: [
        { column: "notes", section: "More" },
        { column: "number", section: "Basics" },
      ],
    });
    await ready();
    expect(screen.getAllByRole("heading", { level: 3 }).map((one) => one.textContent)).toEqual([
      "More",
      "Basics",
    ]);
  });
});

/** Types into the client picker, waits for the list, and chooses a name. */
async function pickClient(search: string, name = /Ada Lovelace/) {
  const box = screen.getByPlaceholderText("Search client");
  fireEvent.click(box);
  fireEvent.change(box, { target: { value: search } });
  fireEvent.keyDown(box, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name }));
}

describe("checks before sending", () => {
  test("a required field left empty is refused, with nothing sent", async () => {
    const { act } = draw(null, create);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Create invoice" }));
    expect((await screen.findAllByText("This is required.")).length).toBe(2);
    expect(act).not.toHaveBeenCalled();
  });

  test("a value of the wrong type is refused", async () => {
    const { act } = draw(null, create);
    await ready();
    type(/Number/, "INV-1");
    await pickClient("Ada");
    type(/Lines/, "2.5");
    fireEvent.click(screen.getByRole("button", { name: "Create invoice" }));
    expect(await screen.findByText("Enter a whole number.")).toBeTruthy();
    expect(act).not.toHaveBeenCalled();
  });

  test("a field's own required flag overrides the column", async () => {
    const { act } = draw(null, {
      ...create,
      fields: [{ column: "notes", required: true }],
    });
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Create invoice" }));
    expect(await screen.findByText("This is required.")).toBeTruthy();
    expect(act).not.toHaveBeenCalled();
  });
});

describe("sending", () => {
  test("create calls the submit action with the filled fields only", async () => {
    const { act } = draw(null, create);
    await ready();
    type(/Number/, "INV-7");
    await pickClient("Ada");
    type(/Status/, "paid");
    fireEvent.click(screen.getByLabelText(/Paid in full/));
    fireEvent.click(screen.getByRole("button", { name: "Create invoice" }));
    await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
    expect(act).toHaveBeenCalledWith("config/submit", {
      inputs: { number: "INV-7", client: "c1", status: "paid", paid: true },
    });
  });

  test("the button shows it is working, and cannot be pressed twice", async () => {
    let finish: (outcome: ActOutcome) => void = () => {};
    const { act } = draw(
      null,
      create,
      () =>
        new Promise<ActOutcome>((resolve) => {
          finish = resolve;
        }),
    );
    await ready();
    type(/Number/, "INV-7");
    await pickClient("Ada");
    const send = screen.getByRole("button", { name: "Create invoice" }) as HTMLButtonElement;
    fireEvent.click(send);
    await waitFor(() => expect(send.disabled).toBe(true));
    fireEvent.click(send);
    expect(act).toHaveBeenCalledTimes(1);
    finish({ ok: true });
    await waitFor(() => expect(send.disabled).toBe(false));
  });

  test("the server's answer for a field is drawn at that field, and a failure says why", async () => {
    draw(null, create, {
      ok: false,
      message: "The invoice could not be saved.",
      fields: { number: "That number is already used." },
    });
    await ready();
    type(/Number/, "INV-1");
    await pickClient("Ada");
    fireEvent.click(screen.getByRole("button", { name: "Create invoice" }));
    expect(await screen.findByText("That number is already used.")).toBeTruthy();
    expect(screen.getByText("The invoice could not be saved.")).toBeTruthy();
    // What was typed is still there.
    expect((screen.getByLabelText(/Number/) as HTMLInputElement).value).toBe("INV-1");
    // Typing in the field takes its message away.
    type(/Number/, "INV-2");
    expect(screen.queryByText("That number is already used.")).toBeNull();
  });

  test("a failure with no fields still shows its words", async () => {
    draw(null, create, async () => {
      throw new Error("The server did not answer.");
    });
    await ready();
    type(/Number/, "INV-1");
    await pickClient("Ada");
    fireEvent.click(screen.getByRole("button", { name: "Create invoice" }));
    expect(await screen.findByText("The server did not answer.")).toBeTruthy();
  });

  test("Cancel is drawn only when the host can close", async () => {
    draw(null, create);
    await ready();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    cleanup();
    const { onClose } = draw(null, create, { ok: true }, { close: true });
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("the create form starts again after it was saved", async () => {
    draw(null, create);
    await ready();
    type(/Number/, "INV-7");
    await pickClient("Ada");
    fireEvent.click(screen.getByRole("button", { name: "Create invoice" }));
    await waitFor(() =>
      expect((screen.getByLabelText(/Number/) as HTMLInputElement).value).toBe(""),
    );
    expect((screen.getByPlaceholderText("Search client") as HTMLInputElement).value).toBe("");
    // Nothing is marked wrong on the fresh form.
    expect(screen.queryByText("This is required.")).toBeNull();
    // And it can be sent again only when filled again.
    fireEvent.click(screen.getByRole("button", { name: "Create invoice" }));
    expect((await screen.findAllByText("This is required.")).length).toBe(2);
  });
});

describe("edit", () => {
  const record = {
    id: "r1",
    number: "INV-1",
    client: "c2",
    total: 12000,
    count: 3,
    status: "open",
    issued: "2026-11-20",
    paid: false,
    notes: "First",
  };
  const edit = { mode: "edit", fields: everyField, submitLabel: "Save" };

  test("the fields are filled from the record", async () => {
    draw(record, edit);
    await ready();
    expect((screen.getByLabelText(/Number/) as HTMLInputElement).value).toBe("INV-1");
    expect((screen.getByLabelText(/Total/) as HTMLInputElement).value).toBe("120.00");
    expect((screen.getByLabelText(/Status/) as HTMLSelectElement).value).toBe("open");
    expect((screen.getByLabelText(/Issued/) as HTMLInputElement).value).toBe("Nov 20, 2026");
    expect((screen.getByLabelText(/Notes/) as HTMLTextAreaElement).value).toBe("First");
    expect(screen.getByPlaceholderText("Search client")).toBeTruthy();
  });

  test("only what changed is sent, with the record", async () => {
    const { act } = draw(record, edit);
    await ready();
    type(/Number/, "INV-1B");
    type(/Total/, "99");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
    expect(act).toHaveBeenCalledWith("config/submit", {
      record: "r1",
      inputs: { number: "INV-1B", total: 9900 },
    });
  });

  test("a letter added to a text of several lines keeps its line breaks", async () => {
    const notes = "Line one\r\nLine two";
    const { act } = draw({ ...record, notes }, edit);
    await ready();
    fireEvent.change(screen.getByLabelText(/Notes/), { target: { value: "Line one\nLine two!" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
    expect(act).toHaveBeenCalledWith("config/submit", {
      record: "r1",
      inputs: { notes: `${notes}!` },
    });
  });

  test("a text that has several lines gets a box that keeps them, whatever its column says", async () => {
    const number = "Line one\r\nLine two";
    const { act } = draw({ ...record, number }, edit);
    await ready();
    const box = () => screen.getByLabelText(/Number/);
    expect(box().tagName).toBe("TEXTAREA");
    // It is the same box when the last line break is taken out.
    type(/Number/, "Line one");
    expect(box().tagName).toBe("TEXTAREA");
    type(/Number/, "Line one\nLine two!");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
    expect(act).toHaveBeenCalledWith("config/submit", {
      record: "r1",
      inputs: { number: `${number}!` },
    });
  });

  test("a letter typed in it and taken out again is no change, also with the line breaks of Windows", async () => {
    const { act } = draw({ ...record, notes: "Line one\r\nLine two" }, edit);
    await ready();
    type(/Notes/, "Line one\nLine two!");
    type(/Notes/, "Line one\nLine two");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Nothing has changed yet.");
    type(/Number/, "INV-2");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
    expect(act).toHaveBeenCalledWith("config/submit", {
      record: "r1",
      inputs: { number: "INV-2" },
    });
  });

  test("an emptied optional field is sent as nothing", async () => {
    const { act } = draw(record, edit);
    await ready();
    type(/Notes/, "");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
    expect(act.mock.calls[0]?.[1]).toEqual({ record: "r1", inputs: { notes: null } });
  });

  test("with nothing changed nothing is sent, and it says so", async () => {
    const { act } = draw(record, edit);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Nothing has changed yet.")).toBeTruthy();
    expect(act).not.toHaveBeenCalled();
  });

  test("the edit form keeps its values after saving", async () => {
    draw(record, edit);
    await ready();
    type(/Number/, "INV-1B");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    expect((screen.getByLabelText(/Number/) as HTMLInputElement).value).toBe("INV-1B");
  });
});

describe("the reference picker", () => {
  test("lists what the server offers, and searches as the person types", async () => {
    const { choices } = draw(null, create);
    await ready();
    await waitFor(() => expect(choices).toHaveBeenCalledWith("record", "client", ""));
    const box = screen.getByPlaceholderText("Search client");
    fireEvent.click(box);
    fireEvent.change(box, { target: { value: "gra" } });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    await waitFor(() => expect(choices).toHaveBeenCalledWith("record", "client", "gra"));
    const list = await screen.findByRole("option", { name: /Grace Hopper/ });
    expect(screen.queryByRole("option", { name: /Ada Lovelace/ })).toBeNull();
    expect(list).toBeTruthy();
  });

  test("lists rows before anything is typed, says when there are more, and when nothing matches (#291)", async () => {
    const { choices } = draw(null, create);
    // The first read holds only the first of many: the host says so with `more`.
    choices.mockImplementation(async (_input, _column, search) =>
      search === ""
        ? Object.assign(CLIENTS.slice(0, 2), { more: true })
        : CLIENTS.filter((one) => one.label.toLowerCase().includes(search.toLowerCase())),
    );
    await ready();
    const box = screen.getByPlaceholderText("Search client");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(await screen.findByRole("option", { name: /Ada Lovelace/ })).toBeTruthy();
    expect(await screen.findByText("Showing the first 2. Type to find others.")).toBeTruthy();
    fireEvent.change(box, { target: { value: "turing" } });
    expect(await screen.findByRole("option", { name: /Alan Turing/ })).toBeTruthy();
    expect(screen.queryByText(/Showing the first/)).toBeNull();
    fireEvent.change(box, { target: { value: "zzz" } });
    expect(await screen.findByText("Nothing has “zzz”.")).toBeTruthy();
  });

  test("a chosen row sends its id, not its name", async () => {
    const { act } = draw(null, create);
    await ready();
    type(/Number/, "INV-9");
    await pickClient("alan", /Alan Turing/);
    fireEvent.click(screen.getByRole("button", { name: "Create invoice" }));
    await waitFor(() => expect(act).toHaveBeenCalled());
    expect(act.mock.calls[0]?.[1]?.inputs).toEqual({ number: "INV-9", client: "c3" });
  });

  test("the chosen row shows its name while editing", async () => {
    draw(
      { id: "r1", number: "INV-1", client: "c2" },
      {
        mode: "edit",
        fields: [{ column: "number" }, { column: "client" }],
      },
    );
    await ready();
    const box = screen.getByPlaceholderText("Search client") as HTMLInputElement;
    await waitFor(() => expect(box.value).toBe("Grace Hopper"));
  });
});

describe("the reference picker with several choices (#296)", () => {
  // Sixty rows: the first read holds fifty, and says there are more.
  const MANY: Choice[] = Array.from({ length: 60 }, (_, index) => ({
    value: `h${index + 1}`,
    label: `Helper ${String(index + 1).padStart(2, "0")}`,
  }));
  const several = { ...create, fields: [{ column: "number" }, { column: "helpers" }] };
  const serve = (choices: Setup["choices"]) =>
    choices.mockImplementation(async (_input, _column, search) => {
      const found = MANY.filter((one) => one.label.toLowerCase().includes(search.toLowerCase()));
      return found.length > 50 ? Object.assign(found.slice(0, 50), { more: true }) : found;
    });
  const box = () => screen.getByRole("combobox", { name: /Helpers/ }) as HTMLInputElement;

  test("searches the server past the first 50, and a row found is added to the chosen", async () => {
    const { act, choices } = draw(null, several);
    serve(choices);
    await ready();
    type(/Number/, "INV-7");
    fireEvent.focus(box());
    expect(await screen.findByRole("option", { name: "Helper 01" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Helper 58" })).toBeNull();
    expect(await screen.findByText("Showing the first 50. Type to find others.")).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: "Helper 02" }));
    fireEvent.change(box(), { target: { value: "helper 58" } });
    await waitFor(() => expect(choices).toHaveBeenCalledWith("record", "helpers", "helper 58"));
    fireEvent.click(await screen.findByRole("option", { name: "Helper 58" }));
    expect(screen.getByLabelText("Helper 02")).toBeTruthy();
    expect(screen.getByLabelText("Helper 58")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create invoice" }));
    await waitFor(() => expect(act).toHaveBeenCalled());
    expect(act.mock.calls[0]?.[1]?.inputs).toEqual({ number: "INV-7", helpers: ["h2", "h58"] });
  });

  test("rows already chosen stay shown and removable after a search, and the states are said", async () => {
    const { act, choices } = draw(null, several);
    serve(choices);
    await ready();
    type(/Number/, "INV-8");
    fireEvent.focus(box());
    fireEvent.click(await screen.findByRole("option", { name: "Helper 03" }));
    fireEvent.change(box(), { target: { value: "helper 59" } });
    fireEvent.click(await screen.findByRole("option", { name: "Helper 59" }));
    // Choosing a row found by a search empties the box, and lists the first rows again.
    await waitFor(() => expect(box().value).toBe(""));
    // A search that finds neither: both chips are still there, under their names.
    fireEvent.focus(box());
    fireEvent.change(box(), { target: { value: "zzz" } });
    expect(await screen.findByText("Nothing has “zzz”.")).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Helper 03" })).toBeNull();
    expect(screen.getByLabelText("Helper 03")).toBeTruthy();
    expect(screen.getByLabelText("Helper 59")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Remove Helper 03"));
    expect(screen.queryByLabelText("Helper 03")).toBeNull();
    fireEvent.keyDown(box(), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Create invoice" }));
    await waitFor(() => expect(act).toHaveBeenCalled());
    expect(act.mock.calls[0]?.[1]?.inputs).toEqual({ number: "INV-8", helpers: ["h59"] });
  });
});

describe("a chosen row past the first 50 is named (#300)", () => {
  // Sixty clients: the first read holds fifty. c60 is past them; c59 is hidden by row rules.
  const SIXTY: Choice[] = Array.from({ length: 60 }, (_, index) => ({
    value: `c${index + 1}`,
    label: `Client ${String(index + 1).padStart(2, "0")}`,
  }));
  const serve = (choices: Setup["choices"]) =>
    choices.mockImplementation(async (_input, _column, search, chosen) => {
      const found = SIXTY.filter((one) => one.label.toLowerCase().includes(search.toLowerCase()));
      const list = found.length > 50 ? found.slice(0, 50) : found;
      const named = SIXTY.filter((one) => chosen?.includes(one.value) && one.value !== "c59");
      return Object.assign(list, {
        ...(found.length > 50 ? { more: true } : {}),
        ...(chosen ? { named } : {}),
      });
    });
  const edit = (fields: string[]) => ({
    mode: "edit",
    fields: fields.map((column) => ({ column })),
  });

  test("editing a record shows its client by name at once, with nothing typed", async () => {
    const { choices } = draw(
      { id: "r1", number: "INV-1", client: "c60" },
      edit(["number", "client"]),
    );
    serve(choices);
    await ready();
    const box = screen.getByPlaceholderText("Search client") as HTMLInputElement;
    await waitFor(() => expect(box.value).toBe("Client 60"));
    expect(choices).toHaveBeenCalledWith("record", "client", "", ["c60"]);
    expect(choices.mock.calls.some((call) => call[2] !== "")).toBe(false);
  });

  test("a search typed over the chosen row's name is kept while the list changes", async () => {
    const { choices } = draw(
      { id: "r1", number: "INV-1", client: "c60" },
      edit(["number", "client"]),
    );
    serve(choices);
    await ready();
    const box = screen.getByPlaceholderText("Search client") as HTMLInputElement;
    await waitFor(() => expect(box.value).toBe("Client 60"));
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.change(box, { target: { value: "client 0" } });
    await waitFor(() => expect(choices).toHaveBeenCalledWith("record", "client", "client 0"));
    expect(await screen.findByRole("option", { name: /Client 07/ })).toBeTruthy();
    expect(box.value).toBe("client 0");
  });

  test("a chosen row hidden by row rules is said in words, not by its ID", async () => {
    const { choices } = draw(
      { id: "r1", number: "INV-1", client: "c59" },
      edit(["number", "client"]),
    );
    serve(choices);
    await ready();
    const box = screen.getByPlaceholderText("Search client") as HTMLInputElement;
    await waitFor(() => expect(box.value).toBe("A row you can't see"));
  });

  test("the several-choice field names its chips the same way", async () => {
    const { choices } = draw(
      { id: "r1", number: "INV-1", helpers: ["c3", "c60", "c59"] },
      edit(["number", "helpers"]),
    );
    serve(choices);
    await ready();
    expect(await screen.findByLabelText("Remove Client 60")).toBeTruthy();
    expect(screen.getByLabelText("Remove Client 03")).toBeTruthy();
    expect(screen.getByLabelText("Remove A row you can't see")).toBeTruthy();
    expect(screen.queryByText("c60")).toBeNull();
  });

  test("Enter with the list open and nothing highlighted closes it, and does not send the form", async () => {
    const { act, choices } = draw(null, create);
    serve(choices);
    await ready();
    type(/Number/, "INV-9");
    const box = screen.getByPlaceholderText("Search client");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(await screen.findByRole("option", { name: /Client 01/ })).toBeTruthy();
    // Up from the first row leaves the list open with no row highlighted.
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(box.getAttribute("aria-expanded")).toBe("true");
    expect(box.getAttribute("aria-activedescendant")).toBeNull();
    const sent = fireEvent.keyDown(box, { key: "Enter" });
    expect(sent).toBe(false); // the default (sending the form) was prevented
    await waitFor(() => expect(box.getAttribute("aria-expanded")).toBe("false"));
    expect(act).not.toHaveBeenCalled();
  });
});

describe("while building", () => {
  test("the fields are drawn inert, with what they send", async () => {
    const { act, choices } = draw(null, create, { ok: true }, { building: true });
    await screen.findByText(/Sends with:/);
    expect(screen.getByText(/Sends with: Number, Client, Total/)).toBeTruthy();
    expect((screen.getByLabelText(/Number/) as HTMLInputElement).disabled).toBe(true);
    // The button is drawn as people will see it, and does nothing: it is inert.
    const submit = screen.getByRole("button", { name: "Create invoice" });
    expect(submit.closest("[inert]")).not.toBeNull();
    fireEvent.click(submit);
    expect(act).not.toHaveBeenCalled();
    expect(choices).not.toHaveBeenCalled();
    within(document.body).getByText(/Sends with:/);
  });
});

describe("a form in a side sheet or a modal", () => {
  test("is laid on the grid as placed, as a page is (the maker sizes the sheet)", async () => {
    const definition = corePack.definitions.find((one) => one.type === "core/form");
    if (!definition) throw new Error("core/form has no definition");
    const registry: ViewRegistry = new Map<string, ViewEntry>([
      // biome-ignore lint/suspicious/noExplicitAny: the registry holds views of every widget's configuration
      ["core/form", { definition, View: (props: WidgetViewProps<any>) => <FormView {...props} /> }],
    ]);
    const client: PageDataClient = { read: async () => ({ inputs: { record: wire({}) } }) };
    const { container } = render(
      <PageView
        widgets={[widget({ mode: "create", fields: [{ column: "number" }] })]}
        filters={[]}
        registry={registry}
        client={client}
        filterValues={{}}
        onFilterValues={() => {}}
        over
      />,
    );
    const cell = await waitFor(() => {
      const found = container.querySelector('[aria-label="New invoice"]');
      if (!found) throw new Error("not drawn yet");
      return found;
    });
    expect(cell.className).toContain("grid-row");
    // The overlay is the one scroller: rows are as tall as what is in them, not a fixed height.
    expect(cell.parentElement?.className).not.toContain("auto-rows-[2.5rem]");
    expect(cell.parentElement?.className).toContain("grid-cols-12");
  });

  test("a field shown in dollars doesn't borrow the column's description of cents", async () => {
    const described = columns.map((one) =>
      one.name === "total" ? { ...one, description: "What is owed, in cents." } : one,
    );
    const definition = corePack.definitions.find((one) => one.type === "core/form");
    if (!definition) throw new Error("core/form has no definition");
    const registry: ViewRegistry = new Map<string, ViewEntry>([
      // biome-ignore lint/suspicious/noExplicitAny: the registry holds views of every widget's configuration
      ["core/form", { definition, View: (props: WidgetViewProps<any>) => <FormView {...props} /> }],
    ]);
    const client: PageDataClient = {
      read: async () =>
        ({
          inputs: { record: { shape: "record", columns: described, record: {} } },
        }) as never,
    };
    render(
      <PageView
        widgets={[
          widget({
            mode: "create",
            fields: [{ column: "total", format: { style: "currency", minorUnits: true } }],
          }),
        ]}
        filters={[]}
        registry={registry}
        client={client}
        filterValues={{}}
        onFilterValues={() => {}}
      />,
    );
    await screen.findByLabelText(/Total/);
    expect(screen.queryByText("What is owed, in cents.")).toBeNull();
  });
});

describe("what a field starts with", () => {
  const todayText = () => {
    const now = new Date();
    const two = (n: number) => String(n).padStart(2, "0");
    return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  };
  /** Today as the date box shows it: "Nov 21, 2026". */
  const shownToday = () =>
    new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(new Date());
  const starts = (fields: object[], mode = "create") => ({
    mode,
    fields,
    submitLabel: "Create invoice",
  });

  test("a date starts today and the person may change it", async () => {
    draw(null, starts([{ column: "issued", initial: { kind: "today" } }, { column: "sent" }]));
    await ready();
    const issued = screen.getByLabelText(/Issued/) as HTMLInputElement;
    expect(issued.value).toBe(shownToday());
    type(/Issued/, "2026-01-02");
    expect((screen.getByLabelText(/Issued/) as HTMLInputElement).value).toBe("2026-01-02");
    expect((screen.getByLabelText(/Sent/) as HTMLInputElement).value).toBe("");
  });

  test("a timestamp starts now", async () => {
    draw(null, starts([{ column: "sent", initial: { kind: "today" } }]));
    await ready();
    expect((screen.getByLabelText(/Sent/) as HTMLInputElement).value).not.toBe("");
  });

  test("it is sent with the record when left as it started", async () => {
    const { act } = draw(null, starts([{ column: "issued", initial: { kind: "today" } }]));
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Create invoice" }));
    await waitFor(() => expect(act).toHaveBeenCalled());
    expect(act.mock.calls[0]?.[1]?.inputs).toEqual({ issued: todayText() });
  });

  test("a time is typed on the reader's clock and sent as the moment it is, with its zone (D21)", async () => {
    const was = process.env.TZ;
    process.env.TZ = "America/Los_Angeles";
    try {
      const { act } = draw(null, starts([{ column: "number" }, { column: "sent" }]));
      await ready();
      type(/Number/, "INV-7");
      fireEvent.change(screen.getByLabelText(/Sent/), { target: { value: "2026-11-21T19:30" } });
      fireEvent.click(screen.getByRole("button", { name: "Create invoice" }));
      await waitFor(() => expect(act).toHaveBeenCalled());
      // 19:30 in Los Angeles is 03:30 UTC the next day.
      expect(act.mock.calls[0]?.[1]?.inputs).toMatchObject({ sent: "2026-11-22T03:30:00.000Z" });
    } finally {
      if (was === undefined) Reflect.deleteProperty(process.env, "TZ");
      else process.env.TZ = was;
    }
  });

  test("a fixed value starts the field", async () => {
    draw(null, starts([{ column: "number", initial: { kind: "value", value: "INV-0" } }]));
    await ready();
    expect((screen.getByLabelText(/Number/) as HTMLInputElement).value).toBe("INV-0");
  });

  test("the person filling it in starts a text field, when the host knows them", async () => {
    draw(null, starts([{ column: "number", initial: { kind: "me", as: "email" } }]), undefined, {
      user: { id: "u1", email: "maya@fernhill.example", groups: [] },
    });
    await ready();
    expect((screen.getByLabelText(/Number/) as HTMLInputElement).value).toBe(
      "maya@fernhill.example",
    );
  });

  test("with nobody known, the field starts empty", async () => {
    draw(null, starts([{ column: "number", initial: { kind: "me" } }]));
    await ready();
    expect((screen.getByLabelText(/Number/) as HTMLInputElement).value).toBe("");
  });

  test("in edit mode the record's own value wins, and an empty one stays empty", async () => {
    draw(
      { id: "i1", issued: "2020-05-05", number: "INV-7" },
      starts(
        [
          { column: "issued", initial: { kind: "today" } },
          { column: "sent", initial: { kind: "today" } },
        ],
        "edit",
      ),
    );
    await ready();
    expect((screen.getByLabelText(/Issued/) as HTMLInputElement).value).toBe("May 5, 2020");
    expect((screen.getByLabelText(/Sent/) as HTMLInputElement).value).toBe("");
  });

  test("after saving a new record the fields start again", async () => {
    draw(null, starts([{ column: "issued", initial: { kind: "today" } }, { column: "number" }]));
    await ready();
    type(/Issued/, "2026-01-02");
    type(/Number/, "INV-9");
    fireEvent.click(screen.getByRole("button", { name: "Create invoice" }));
    await waitFor(() =>
      expect((screen.getByLabelText(/Issued/) as HTMLInputElement).value).toBe(shownToday()),
    );
  });
});

describe("what a form asks for, by the server's rule", () => {
  test("a required column with a default starts with it and has no asterisk; a required reference has one", async () => {
    columns.push(
      col("minutes", "integer", "Minutes", { required: true, default: 20 }),
      col("pet", "reference", "Pet", { references: "pets", required: true }),
    );
    draw(null, { mode: "create", fields: [{ column: "minutes" }, { column: "pet" }] });
    const minutes = (await screen.findByLabelText(/Minutes/)) as HTMLInputElement;
    expect(minutes.value).toBe("20");
    const label = (name: string) => screen.getByText(name, { selector: "label" }).parentElement;
    expect(label("Minutes")?.textContent).not.toContain("*");
    expect(label("Pet")?.textContent).toContain("*");
  });
});

describe("a form whose submit asks to confirm", () => {
  /** The page with the real host: the dialog, and the server's call, are the host's. */
  function drawConfirming(refusal?: Error) {
    const call = vi.fn(async () => {
      if (refusal) throw refusal;
      return { client: [] };
    });
    const client: PageDataClient = {
      read: async () => ({ inputs: { record: wire({}) } }),
      act: call,
    };
    render(
      <ToastProvider>
        <PageView
          widgets={[
            widget({
              mode: "create",
              fields: [{ column: "number" }, { column: "notes" }],
              submitLabel: "Create invoice",
              submit: {
                confirm: { title: "Create it?", button: "Yes, create" },
                steps: [{ do: "create", table: "invoices", set: {} }],
              },
            }),
          ]}
          filters={[]}
          registry={viewRegistry(corePack)}
          client={client}
          filterValues={{}}
          onFilterValues={() => {}}
        />
      </ToastProvider>,
    );
    return call;
  }

  test("sends what was typed once confirmed", async () => {
    const call = drawConfirming();
    await ready();
    type(/Number/, "INV-9");
    fireEvent.click(screen.getByRole("button", { name: "Create invoice" }));
    fireEvent.click(await screen.findByRole("button", { name: "Yes, create" }));
    await waitFor(() => expect(call).toHaveBeenCalledTimes(1));
    expect(call).toHaveBeenCalledWith("form", "config/submit", {
      records: {},
      inputs: { number: "INV-9" },
      idempotencyKey: expect.any(String),
    });
  });

  test("a refusal of a field is handed back to the form, which keeps what was typed", async () => {
    const call = drawConfirming(
      new ActionError("Check what you typed.", 400, { number: "is taken" }),
    );
    await ready();
    type(/Number/, "INV-9");
    fireEvent.click(screen.getByRole("button", { name: "Create invoice" }));
    fireEvent.click(await screen.findByRole("button", { name: "Yes, create" }));
    await waitFor(() => expect(call).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("is taken")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((screen.getByLabelText(/Number/) as HTMLInputElement).value).toBe("INV-9");
  });
});

describe("an edit form whose record is read again", () => {
  const record = { id: "r1", number: "A", notes: "First", total: 100 };
  const config = {
    mode: "edit",
    fields: [{ column: "number" }, { column: "notes" }],
    submitLabel: "Save",
  };
  const show = (row: Record<string, unknown>) => (
    <FormView
      config={config as never}
      data={{ record: wire(row) } as never}
      size={{ w: 6, h: 8, narrow: false }}
      emit={() => undefined}
      building={false}
      act={async () => ({ ok: true })}
    />
  );

  test("keeps what was typed when another column changed", async () => {
    const view = render(show(record));
    fireEvent.change(await screen.findByLabelText(/Number/), { target: { value: "Typed" } });
    view.rerender(show({ ...record, total: 250 }));
    expect((screen.getByLabelText(/Number/) as HTMLInputElement).value).toBe("Typed");
  });

  test("takes the new value of a field that was not touched, and says when a touched one changed", async () => {
    const view = render(show(record));
    fireEvent.change(await screen.findByLabelText(/Number/), { target: { value: "Typed" } });
    view.rerender(show({ ...record, number: "B", notes: "Second" }));
    expect((screen.getByLabelText(/Number/) as HTMLInputElement).value).toBe("Typed");
    expect((screen.getByLabelText(/Notes/) as HTMLTextAreaElement).value).toBe("Second");
    expect(screen.getByText(/Number was changed by someone else/)).toBeTruthy();
  });

  test("starts again for another record", async () => {
    const view = render(show(record));
    fireEvent.change(await screen.findByLabelText(/Number/), { target: { value: "Typed" } });
    view.rerender(show({ ...record, id: "r2", number: "Z" }));
    expect((screen.getByLabelText(/Number/) as HTMLInputElement).value).toBe("Z");
  });
});
