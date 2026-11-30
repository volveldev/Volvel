// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { CasesEditor, problemsOf, ValuesEditor } from "./screens/FlowEditor.tsx";
import {
  FormDesigner,
  fieldName,
  fieldsOfWhole,
  grantsFor,
  kindOf,
  type PickableNode,
  quoted,
  ScriptInputs,
  typeWords,
  unquoted,
  updateGrants,
  WebhookSettings,
  wholeOf,
} from "./screens/FlowSteps.tsx";

afterEach(cleanup);

const sendEmail: PickableNode = {
  path: "core/send-email",
  label: "Send email",
  category: "Core",
  description: "Sends a message through an SMTP connection.",
  takes: ["connection"],
  input: {
    properties: {
      connection: { type: "string", title: "Mail connection", "x-pick": "connection" },
      to: { title: "To" },
      subject: { type: "string", title: "Subject" },
      text: { type: "string", title: "Message" },
    },
    required: ["connection", "to", "subject"],
  },
};
const choices = {
  connection: [{ value: "mail/outbox", label: "mail/outbox" }],
  table: [],
  event: [],
};

test("plain text becomes an expression that gives it, and comes back as it was", () => {
  expect(quoted("mail/outbox")).toBe("'mail/outbox'");
  expect(unquoted(quoted("it's \\ here"))).toBe("it's \\ here");
  // An expression that is more than text is left alone.
  expect(unquoted("trigger.to")).toBeUndefined();
  expect(unquoted("'a' + 'b'")).toBeUndefined();
});

test("a step hands its script what was chosen in its fields, and only what the script takes", () => {
  expect(grantsFor(sendEmail, { connection: "'mail/outbox'", to: "trigger.to" })).toEqual({
    connections: ["mail/outbox"],
  });
  expect(grantsFor(sendEmail, { to: "trigger.to" })).toBeUndefined();
  expect(grantsFor({ ...sendEmail, takes: [] }, { connection: "'mail/outbox'" })).toBeUndefined();
});

test("a node's input is filled in field by field, and choosing a connection hands it over", () => {
  const changes: Record<string, unknown>[] = [];
  const node = { type: "script", script: "core/send-email", inputs: {} };
  const { rerender } = render(
    <ScriptInputs
      node={node}
      spec={sendEmail}
      choices={choices}
      onChange={(c) => changes.push(c)}
    />,
  );
  // One row for each input: its name, its type, whether it is needed, and the box.
  const row = (name: string) => document.querySelector(`[data-input="${name}"]`) as HTMLElement;
  expect(within(row("subject")).getByText("text")).toBeTruthy();
  expect(within(row("subject")).getByText("required")).toBeTruthy();
  expect(within(row("text")).getByText("optional")).toBeTruthy();
  expect(within(row("text")).getByText("Not sent")).toBeTruthy();
  expect(within(row("subject")).getByText("Not set")).toBeTruthy();
  fireEvent.click(screen.getByLabelText(/^subject/));
  fireEvent.change(screen.getByLabelText(/^subject/), { target: { value: "'Hello'" } });
  expect(changes.at(-1)).toEqual({ inputs: { subject: "'Hello'" }, with: undefined });

  rerender(
    <ScriptInputs
      node={{ ...node, inputs: { connection: "'mail/outbox'", subject: "'Hello'" } }}
      spec={sendEmail}
      choices={choices}
      onChange={(c) => changes.push(c)}
    />,
  );
  // Emptying a field takes it out of the input, and what is handed over follows the fields.
  fireEvent.change(screen.getByLabelText(/^subject/), { target: { value: "" } });
  expect(changes.at(-1)).toEqual({
    inputs: { connection: "'mail/outbox'" },
    with: { connections: ["mail/outbox"] },
  });
  // The whole input can be one expression instead.
  fireEvent.click(screen.getByRole("radio", { name: "One expression" }));
  expect(changes.at(-1)).toEqual({
    input: "{'connection': 'mail/outbox', 'subject': 'Hello'}",
    inputs: undefined,
  });
});

test("going back from one expression keeps the mapping when it is a list of fields, and says what is lost when it is not", () => {
  const changes: Record<string, unknown>[] = [];
  const whole = {
    type: "script",
    script: "core/send-email",
    input: "{'subject': 'Hi', 'to': trigger.to}",
  };
  render(
    <ScriptInputs
      node={whole}
      spec={sendEmail}
      choices={choices}
      onChange={(c) => changes.push(c)}
    />,
  );
  fireEvent.click(screen.getByRole("radio", { name: "Field by field" }));
  expect(changes.at(-1)).toEqual({
    input: undefined,
    inputs: { subject: "'Hi'", to: "trigger.to" },
    with: undefined,
  });
  cleanup();
  // An expression that is more than a map of fields is not thrown away unasked.
  render(
    <ScriptInputs
      node={{ ...whole, input: "trigger.payload" }}
      spec={sendEmail}
      choices={choices}
      onChange={(c) => changes.push(c)}
    />,
  );
  const before = changes.length;
  fireEvent.click(screen.getByRole("radio", { name: "Field by field" }));
  expect(changes).toHaveLength(before);
  expect(screen.getByRole("alert").textContent).toContain("more than a list of fields");
  fireEvent.click(screen.getByRole("button", { name: "Keep the expression" }));
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "Field by field" }));
  fireEvent.click(screen.getByRole("button", { name: "Drop it and go field by field" }));
  expect(changes.at(-1)).toMatchObject({ input: undefined, inputs: {} });
});

test("a literal map is read back into its fields, and anything else is not", () => {
  expect(fieldsOfWhole("{}")).toEqual({});
  expect(fieldsOfWhole(wholeOf({ a: "trigger.a", b: "f(1, 2) + 'x, y'" }))).toEqual({
    a: "trigger.a",
    b: "f(1, 2) + 'x, y'",
  });
  expect(fieldsOfWhole('{"a": {"k": 1}, "b": [1, 2]}')).toEqual({ a: '{"k": 1}', b: "[1, 2]" });
  // A name without quotes is a value of the flow in CEL, not a field.
  expect(fieldsOfWhole("{a: 1}")).toBeUndefined();
  expect(fieldsOfWhole("trigger")).toBeUndefined();
  expect(fieldsOfWhole("{'a': 1}.a")).toBeUndefined();
  expect(fieldsOfWhole("{'a': 1} + {'b': 2}")).toBeUndefined();
  expect(fieldsOfWhole("{'a': 1, 'a': 2}")).toBeUndefined();
  expect(fieldsOfWhole("{'a'}")).toBeUndefined();
});

// What inventory/place-order takes in Fernhill: text, whole numbers, a total and a moment.
const placeOrder: PickableNode = {
  path: "inventory/place-order",
  label: "Place order",
  category: "Scripts",
  description: "Places an order with VetSupply and records it.",
  takes: [],
  input: {
    properties: {
      line: { type: "string", description: "Stock line to reorder" },
      quantity: { type: "integer", description: "How many to order" },
      total: { type: "number", description: "Order total in dollars" },
      note: { type: "string", format: "date-time", description: "When" },
    },
    required: ["line", "quantity", "total"],
  },
};

test("a script step has one box for each input, with its type, whether it is needed and what it is for", () => {
  render(
    <ScriptInputs
      node={{ type: "script", script: placeOrder.path, inputs: { line: "trigger.line" } }}
      spec={placeOrder}
      choices={choices}
      onChange={() => {}}
    />,
  );
  const row = (name: string) => document.querySelector(`[data-input="${name}"]`) as HTMLElement;
  expect(document.querySelectorAll("[data-input]")).toHaveLength(4);
  expect(within(row("line")).getByText("text")).toBeTruthy();
  expect(within(row("quantity")).getByText("whole number")).toBeTruthy();
  expect(within(row("total")).getByText("number")).toBeTruthy();
  expect(within(row("note")).getByText("date and time")).toBeTruthy();
  expect(within(row("note")).getByText("optional")).toBeTruthy();
  expect(within(row("quantity")).getByText("How many to order")).toBeTruthy();
  // The chips of what is mapped, and the others empty.
  expect(row("line").textContent).toContain("trigger · line");
  expect(within(row("total")).getByText("Not set")).toBeTruthy();
});

test("the kind of an input is what the checker may expect, and nothing where it cannot be definite", () => {
  expect(kindOf({ type: "string" })).toBe("string");
  expect(kindOf({ type: "integer" })).toBe("double");
  expect(kindOf({ type: "number" })).toBe("double");
  expect(kindOf({ type: "boolean" })).toBe("bool");
  expect(kindOf({ type: "array" })).toBe("list");
  expect(kindOf({ type: ["object", "null"] })).toBe("object");
  expect(kindOf({ type: "string", format: "date-time" })).toBeUndefined();
  expect(kindOf({ type: "string", enum: ["a"] })).toBeUndefined();
  expect(kindOf({})).toBeUndefined();
  expect(typeWords({ type: "string", format: "uuid" })).toBe("uuid");
  expect(typeWords({ "x-pick": "table" })).toBe("table");
  expect(typeWords({})).toBe("any");
});

test("the editor says what a node still needs, and what a waiting webhook lacks", () => {
  const specs = new Map([[sendEmail.path, sendEmail]]);
  const start = { type: "trigger", trigger: { type: "webhook", respond: "flow" } };
  const mail = { type: "script", script: "core/send-email", inputs: { to: "trigger.to" } };
  expect(problemsOf({ start, mail }, [{ from: "start", to: "mail" }], specs)).toEqual([
    "start waits for the flow to answer. Add an Answer step.",
    "mail needs: Mail connection.",
    "mail needs: Subject.",
  ]);
  // One expression for the whole input is taken on trust.
  expect(
    problemsOf(
      {
        start: { type: "trigger", trigger: { type: "manual" } },
        mail: { type: "script", script: "core/send-email", input: "trigger" },
      },
      [{ from: "start", to: "mail" }],
      specs,
    ),
  ).toEqual([]);
  expect(
    problemsOf(
      {
        asked: {
          type: "trigger",
          trigger: {
            type: "form",
            title: "",
            fields: [
              { name: "a", label: "A", type: "text" },
              { name: "a", label: "", type: "select" },
            ],
          },
        },
      },
      [],
    ),
  ).toEqual([
    "asked needs a title for its form.",
    "asked needs a different name for each question, in lowercase letters.",
    "asked has a question with no text.",
    "asked has a list with nothing in it: .",
  ]);
});

test("a webhook's settings say how it is checked and who answers", () => {
  const seen: Record<string, unknown>[] = [];
  render(
    <WebhookSettings
      trigger={{ type: "webhook" }}
      sources={[]}
      secrets={[{ value: "SHOP_SIGNING", label: "SHOP_SIGNING" }]}
      onChange={(trigger) => seen.push(trigger as never)}
    />,
  );
  fireEvent.change(screen.getByLabelText("The request is answered"), { target: { value: "flow" } });
  expect(seen.at(-1)).toEqual({ type: "webhook", respond: "flow" });
  fireEvent.change(screen.getByLabelText("Each request is checked"), {
    target: { value: "verify" },
  });
  expect(seen.at(-1)).toEqual({
    type: "webhook",
    verify: { scheme: "hmac-sha256", header: "x-signature", secret: "" },
  });
  fireEvent.change(screen.getByLabelText("The flow is given"), { target: { value: "request" } });
  expect(seen.at(-1)).toEqual({ type: "webhook", input: "request" });
});

test("a form is designed question by question", () => {
  expect(fieldName("Your e-mail address", [])).toBe("your_e_mail_address");
  expect(fieldName("Name", ["name"])).toBe("name_2");
  expect(fieldName("Website", [])).toBe("website_2");
  expect(fieldName("???", [])).toBe("field");

  const seen: { fields: Record<string, unknown>[] }[] = [];
  const trigger = {
    type: "form" as const,
    title: "Tell us",
    fields: [{ name: "message", label: "Message", type: "textarea" as const, required: true }],
  };
  render(<FormDesigner trigger={trigger} onChange={(next) => seen.push(next as never)} />);
  fireEvent.click(screen.getByRole("button", { name: "Add a field" }));
  expect(seen.at(-1)?.fields).toEqual([
    trigger.fields[0],
    { name: "question", label: "Question", type: "text" },
  ]);
  // A list is given something to choose from as soon as it is one.
  fireEvent.change(screen.getByLabelText("Type of field 1"), { target: { value: "pick" } });
  expect(seen.at(-1)?.fields).toEqual([
    { name: "message", label: "Message", type: "select", required: true, options: ["One", "Two"] },
  ]);
  fireEvent.click(screen.getByLabelText("Field 1 is required"));
  expect(seen.at(-1)?.fields).toEqual([{ name: "message", label: "Message", type: "textarea" }]);
  // The last question cannot be taken away.
  fireEvent.click(screen.getByRole("button", { name: /^Edit field 1/ }));
  expect(
    (screen.getByRole("button", { name: "Remove field 1" }) as HTMLButtonElement).disabled,
  ).toBe(true);
});

test("editing one field keeps the grants written in code (FLW-05)", () => {
  const written = { connections: ["crm/main"], tables: ["orders"] };
  const node = { type: "script", script: "core/send-email", inputs: {}, with: written };
  const changes: Record<string, unknown>[] = [];
  render(
    <ScriptInputs
      node={node}
      spec={sendEmail}
      choices={choices}
      onChange={(c) => changes.push(c)}
    />,
  );
  fireEvent.click(screen.getByLabelText(/^subject/));
  fireEvent.change(screen.getByLabelText(/^subject/), { target: { value: "'Hello'" } });
  expect(changes.at(-1)).toEqual({ inputs: { subject: "'Hello'" }, with: written });
});

test("choosing and clearing a connection adds and takes away only that grant (FLW-05)", () => {
  const written = { connections: ["crm/main"], tables: ["orders"] };
  const chosen = updateGrants(sendEmail, written, {}, { connection: "'mail/outbox'" });
  expect(chosen).toEqual({ connections: ["crm/main", "mail/outbox"], tables: ["orders"] });
  expect(updateGrants(sendEmail, chosen, { connection: "'mail/outbox'" }, {})).toEqual(written);
  expect(
    updateGrants(sendEmail, { connections: ["mail/outbox"] }, { connection: "'mail/outbox'" }, {}),
  ).toBeUndefined();
});

test("fields become the one expression that gives the same input (FLW-05)", () => {
  expect(wholeOf({})).toBe("{}");
  expect(wholeOf({ to: "trigger.to", subject: "'Hi'" })).toBe(
    "{'to': trigger.to, 'subject': 'Hi'}",
  );
});

test("typing a name another value has keeps both, and Add and Remove work (FLW-06)", () => {
  const saved: Record<string, string>[] = [];
  render(<ValuesEditor values={{ one: "1", two: "2" }} onChange={(v) => saved.push(v)} />);
  fireEvent.change(screen.getAllByLabelText("Name")[1] as HTMLElement, {
    target: { value: "one" },
  });
  expect(saved.at(-1)).toEqual({ one: "1" });
  expect(screen.getByText(/The name "one" is used twice/)).toBeTruthy();
  fireEvent.change(screen.getAllByLabelText("Name")[1] as HTMLElement, {
    target: { value: "three" },
  });
  expect(saved.at(-1)).toEqual({ one: "1", three: "2" });
  fireEvent.click(screen.getByText("Add a value"));
  expect(Object.keys(saved.at(-1) ?? {})).toHaveLength(3);
  fireEvent.click(screen.getAllByText("Remove value")[0] as HTMLElement);
  expect(saved.at(-1)).toEqual({ three: "2", value_3: "trigger" });
});

test("Add a header seeds a header name and an expression that gives text (FLW-06)", () => {
  const saved: Record<string, string>[] = [];
  render(
    <ValuesEditor
      headers
      legend="Headers"
      add="Add a header"
      values={{}}
      onChange={(v) => saved.push(v)}
    />,
  );
  fireEvent.click(screen.getByText("Add a header"));
  expect(saved.at(-1)).toEqual({ "x-header": "''" });
});

test("a case is renamed when Enter is pressed, not on each key, and a taken name is refused (FLW-08)", () => {
  const onChange = vi.fn();
  const cases = [
    { name: "a", when: "true" },
    { name: "ab", when: "true" },
  ];
  render(<CasesEditor cases={cases} onChange={onChange} />);
  const name = screen.getAllByLabelText("Name")[0] as HTMLInputElement;
  fireEvent.change(name, { target: { value: "b" } });
  fireEvent.change(name, { target: { value: "ab" } });
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.submit(name.closest("form") as HTMLFormElement);
  expect(onChange).not.toHaveBeenCalled();
  expect(screen.getByText(/already used/)).toBeTruthy();
  fireEvent.change(name, { target: { value: "bc" } });
  fireEvent.submit(name.closest("form") as HTMLFormElement);
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange.mock.calls[0]?.[1]).toEqual({ from: "a", to: "bc" });
});

test("WLK-15: a case called otherwise is refused for what it is, not as already used", () => {
  const onChange = vi.fn();
  render(<CasesEditor cases={[{ name: "a", when: "true" }]} onChange={onChange} />);
  const name = screen.getAllByLabelText("Name")[0] as HTMLInputElement;
  fireEvent.change(name, { target: { value: "otherwise" } });
  fireEvent.submit(name.closest("form") as HTMLFormElement);
  expect(onChange).not.toHaveBeenCalled();
  expect(screen.getByText(/way out when no case holds/)).toBeTruthy();
  expect(screen.queryByText(/already used/)).toBeNull();
});
