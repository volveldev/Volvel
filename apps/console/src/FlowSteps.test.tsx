// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { portsOf } from "./flowCanvas.ts";
import { problemsOf } from "./screens/FlowEditor.tsx";
import { resultWords } from "./screens/FlowRows.tsx";
import {
  AnswerInput,
  answerLength,
  COMMON_HEADERS,
  headerProblem,
  MAX_ANSWER_LENGTH,
  statusOf,
} from "./screens/FlowStepAnswer.tsx";
import { FailInput } from "./screens/FlowStepFail.tsx";
import { runsWhat, switchRuns } from "./screens/FlowStepForeach.tsx";
import { JOIN_PROBLEM, JoinArrivals } from "./screens/FlowStepJoin.tsx";
import { childFlowProblems } from "./screens/FlowStepRunFlow.tsx";
import { readAs, SetValues, setNameProblem, valueName } from "./screens/FlowStepSet.tsx";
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
import { momentNote, untilExpression, untilLiteral, WaitInput } from "./screens/FlowStepWait.tsx";
import { CasesEditor } from "./screens/flow/BranchCases.tsx";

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
  fireEvent.click(screen.getByRole("radio", { name: "Expression" }));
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
  fireEvent.click(screen.getByRole("radio", { name: "Fields" }));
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
  fireEvent.click(screen.getByRole("radio", { name: "Fields" }));
  // It says why, stays one expression, and offers no button to throw it away (owner, 0.8.1).
  expect(changes).toHaveLength(before);
  expect(screen.getByRole("alert").textContent).toContain("so it stays one expression");
  expect(screen.queryByRole("button", { name: /Drop it/ })).toBeNull();
  expect(screen.getByRole("radio", { name: "Expression" }).getAttribute("aria-checked")).toBe(
    "true",
  );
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
  fireEvent.click(screen.getByRole("button", { name: "Field" }));
  expect(seen.at(-1)?.fields).toEqual([
    trigger.fields[0],
    { name: "question", label: "Question", type: "text" },
  ]);
  // A form offers what its storage holds: no row of a table, no list.
  fireEvent.click(screen.getByRole("button", { name: /^Message, required/ }));
  expect(screen.queryByRole("radio", { name: "Row of" })).toBeNull();
  expect(screen.queryByRole("radio", { name: "List" })).toBeNull();
  // A list is given something to choose from as soon as it is one.
  fireEvent.click(screen.getByRole("radio", { name: "Pick one" }));
  expect(seen.at(-1)?.fields).toEqual([
    { name: "message", label: "Message", type: "select", required: true, options: ["One", "Two"] },
  ]);
  fireEvent.click(screen.getByRole("switch", { name: "Required" }));
  expect(seen.at(-1)?.fields).toEqual([{ name: "message", label: "Message", type: "textarea" }]);
  // The last question cannot be taken away.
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

test("the value that has a name keeps it: the one that asks for it is refused, and a move renames nothing", () => {
  const saved: Record<string, string>[] = [];
  render(<SetValues step="calc" values={{ one: "1", two: "2" }} onChange={(v) => saved.push(v)} />);
  const boxes = () => screen.getAllByLabelText("Name") as HTMLInputElement[];
  const type = (at: number, value: string) =>
    fireEvent.change(boxes()[at] as HTMLElement, { target: { value } });
  // A later step reads `calc.two`: it still gets the value it got before.
  type(0, "two");
  expect(saved.at(-1)).toEqual({ one: "1", two: "2" });
  const rows = screen.getAllByRole("listitem");
  expect(rows[0]?.textContent).toContain('Until then, this value is saved as "one".');
  expect(rows[1]?.textContent).not.toContain("Until then");
  fireEvent.click(screen.getAllByRole("button", { name: /^Move .* down$/ })[0] as HTMLElement);
  expect(boxes().map((one) => one.value)).toEqual(["two", "two"]);
  expect(Object.entries(saved.at(-1) ?? {})).toEqual([
    ["two", "2"],
    ["one", "1"],
  ]);
  expect(screen.getAllByRole("listitem")[1]?.textContent).toContain("Until then");
  // Once the name is free, the value that asks for it gets it.
  type(0, "total");
  expect(saved.at(-1)).toEqual({ total: "2", two: "1" });
  expect(screen.queryByText(/Until then/)).toBeNull();
});

test("the header that has a name keeps it: the one that asks for it is the one refused", () => {
  const rows = [
    { name: "X-Two", value: "'1'" },
    { name: "x-two", value: "'2'" },
  ];
  const stored = ["x-one", "x-two"];
  expect(headerProblem(rows, 0, 200, stored)).toMatch(/set twice/);
  expect(headerProblem(rows, 1, 200, stored)).toBeUndefined();
});

test("typing a name another value has keeps both, and Add and Remove work (FLW-06)", () => {
  const saved: Record<string, string>[] = [];
  render(<SetValues step="calc" values={{ one: "1", two: "2" }} onChange={(v) => saved.push(v)} />);
  fireEvent.change(screen.getAllByLabelText("Name")[1] as HTMLElement, {
    target: { value: "one" },
  });
  // The draft has both: a map cannot hold one name twice, so the second keeps the name it had.
  expect(saved.at(-1)).toEqual({ one: "1", two: "2" });
  expect(screen.getByText(/The name "one" is used twice/).textContent).toContain(
    'Until then, this value is saved as "two".',
  );
  fireEvent.change(screen.getAllByLabelText("Name")[1] as HTMLElement, {
    target: { value: "three" },
  });
  expect(saved.at(-1)).toEqual({ one: "1", three: "2" });
  fireEvent.click(screen.getByRole("button", { name: "Value" }));
  expect(saved.at(-1)).toEqual({ one: "1", three: "2", value_3: "" });
  expect(screen.getByText(/This value has no expression yet/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove one" }));
  expect(saved.at(-1)).toEqual({ three: "2", value_3: "" });
});

test("a value's name is a word an expression reads, and an old one that is not is explained (#156)", () => {
  const saved: Record<string, string>[] = [];
  render(<SetValues step="calc" values={{ "my-total": "1" }} onChange={(v) => saved.push(v)} />);
  // Kept as it was, and said how a later step reads it.
  expect(screen.getByText(/is not a plain name/).textContent).toContain("calc['my-total']");
  expect(screen.getByText(/Later steps read these as/).textContent).toContain("calc.<name>");
  // Typing makes it one: lowercase, anything else an underscore.
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "My Total-2" } });
  expect(saved.at(-1)).toEqual({ my_total_2: "1" });
  expect(valueName("Grand-Total")).toBe("grand_total");
  expect(readAs("calc", "total")).toBe("calc.total");
  expect(readAs("calc", "it's")).toBe("calc['it\\'s']");
  expect(readAs("calc", "a\\b")).toBe("calc['a\\\\b']");
  expect(setNameProblem([{ name: "", value: "1" }], 0)).toMatch(/name is needed/);
});

test("the rows of Set, an answer's headers and an approval are one list: labelled, moved and removed (POLISH-002)", () => {
  const saved: Record<string, string>[] = [];
  render(
    <SetValues step="calc" values={{ a: "1", b: "2", c: "3" }} onChange={(v) => saved.push(v)} />,
  );
  const list = screen.getByRole("list", { name: "Values" });
  expect(within(list).getAllByRole("group")).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Move c up" }));
  expect(Object.keys(saved.at(-1) ?? {})).toEqual(["a", "c", "b"]);
});

test("Add puts the cursor in the new row's name, and Remove in the row that takes its place (POLISH-007)", async () => {
  render(<SetValues step="calc" values={{ a: "1", b: "2" }} onChange={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Value" }));
  await waitFor(() =>
    expect((document.activeElement as HTMLInputElement | null)?.value).toBe("value_3"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove a" }));
  await waitFor(() => expect((document.activeElement as HTMLInputElement | null)?.value).toBe("b"));
});

test("Header seeds a usual header name with no value yet, and a refused one is said (FLW-06)", () => {
  const saved: Record<string, unknown>[] = [];
  render(<AnswerInput node={{ type: "respond" }} onChange={(change) => saved.push(change)} />);
  expect(screen.getByText(/No headers/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Header" }));
  expect(saved.at(-1)).toEqual({ headers: { "content-type": "" } });
  expect(headerProblem([{ name: "Set-Cookie", value: "''" }], 0)).toMatch(/cannot set/);
  expect(COMMON_HEADERS).not.toContain("set-cookie");
});

test("a header name another row has is offered grayed out with the reason, so no two rows are one header (#934)", async () => {
  const saved: Record<string, unknown>[] = [];
  render(
    <AnswerInput
      node={{ type: "respond", headers: { "x-a": "'1'", "x-b": "'2'" } }}
      onChange={(change) => saved.push(change)}
    />,
  );
  const second = screen.getAllByLabelText("Header name")[1] as HTMLElement;
  fireEvent.click(second);
  fireEvent.keyDown(second, { key: "ArrowDown" });
  fireEvent.change(second, { target: { value: "X-A" } });
  const taken = await screen.findByRole("option", { name: "X-A (already in the list)" });
  expect(taken.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(taken);
  expect(saved).toEqual([]);
});

test("an answer's status is one of the usual ones, or any typed from 200 to 599 (POLISH-011)", () => {
  expect(statusOf("418")).toBe(418);
  expect(statusOf("199")).toBeUndefined();
  expect(statusOf("600")).toBeUndefined();
  expect(statusOf("2xx")).toBeUndefined();
  render(<AnswerInput node={{ type: "respond", status: 201 }} onChange={() => {}} />);
  expect((screen.getByLabelText("Status") as HTMLInputElement).value).toBe("201 Created");
  const preview = screen.getByRole("region", { name: "What will be sent" });
  expect(within(preview).getByText("201 Created")).toBeTruthy();
  expect(within(preview).getByText("No body.")).toBeTruthy();
});

test("an answer's size is measured as the engine measures it, against 256 KB", () => {
  expect(answerLength(200, {}, "hi")).toBe(
    JSON.stringify({ status: 200, headers: {}, body: "hi" }).length,
  );
  expect(answerLength(200, {}, "x".repeat(MAX_ANSWER_LENGTH))).toBeGreaterThan(MAX_ANSWER_LENGTH);
});

test("a picked moment is written as a timestamp, and read back only when it is exactly that (#156)", () => {
  const written = untilExpression("2026-12-01T09:00:00.000Z");
  expect(written).toBe("timestamp('2026-12-01T09:00:00Z')");
  expect(untilLiteral(written)).toBe("2026-12-01T09:00:00.000Z");
  expect(untilLiteral("timestamp('2026-12-01T09:00:00Z') + duration('1h')")).toBeUndefined();
  expect(untilLiteral("trigger.due")).toBeUndefined();
  expect(untilLiteral("")).toBeUndefined();
  const now = Date.parse("2026-11-29T00:00:00Z");
  expect(momentNote("2026-11-01T00:00:00Z", now)?.text).toMatch(/will not wait/);
  expect(momentNote("2027-03-01T00:00:00Z", now)?.text).toMatch(/more than 30 days/);
  expect(momentNote("2026-12-01T00:00:00Z", now)).toBeUndefined();
});

test("a wait for a time cannot fail, and a wait until a moment can (#156)", () => {
  expect(portsOf({ type: "delay", seconds: 60 }).map((one) => one.id)).toEqual(["next"]);
  expect(portsOf({ type: "delay", until: "trigger.due" }).map((one) => one.id)).toEqual([
    "next",
    "error",
  ]);
  expect(portsOf({ type: "fail", message: "'no'" })).toEqual([]);
});

test("Wait switches between a time and a date", () => {
  const saved: Record<string, unknown>[] = [];
  render(<WaitInput node={{ type: "delay", seconds: 120 }} onChange={(c) => saved.push(c)} />);
  fireEvent.click(screen.getByRole("radio", { name: "Until a date" }));
  expect(saved.at(-1)).toEqual({ seconds: undefined, until: "" });
});

test("a For each runs a script, a flow, or a flow the item chooses, and switching clears the other (#156)", () => {
  expect(runsWhat({ type: "foreach", script: "a/b" })).toBe("script");
  expect(runsWhat({ type: "foreach", flow: "" })).toBe("flow");
  expect(runsWhat({ type: "foreach", flowFrom: "item.flow" })).toBe("chosen");
  expect(switchRuns({ type: "foreach", script: "a/b" }, "flow")).toMatchObject({
    script: undefined,
    with: undefined,
    flow: "",
  });
  expect(switchRuns({ type: "foreach", flow: "orders/one" }, "chosen")).toMatchObject({
    flow: undefined,
    flowFrom: "item.flow",
    allow: ["orders/one"],
  });
});

test("a flow that cannot be started from another flow is a problem, naming it (POLISH-009)", () => {
  const flows = new Map([
    ["orders/one", { starts: ["manual"] }],
    ["orders/hook", { starts: ["webhook"] }],
  ]);
  expect(childFlowProblems("run", { type: "subflow", flow: "orders/one" }, flows)).toEqual([]);
  expect(
    childFlowProblems("run", { type: "subflow", flow: "orders/hook" }, flows)[0]?.message,
  ).toBe(
    "run runs orders/hook, which has no manual start, so it cannot be started from another flow.",
  );
  expect(
    childFlowProblems("run", { type: "subflow", flow: "orders/gone" }, flows)[0]?.message,
  ).toMatch(/not a flow of this workspace/);
  expect(
    childFlowProblems(
      "each",
      { type: "foreach", flowFrom: "item.flow", allow: ["orders/one", "orders/hook"] },
      flows,
    ).map((one) => one.field),
  ).toEqual(["allow"]);
  // Before the flows are read, nothing is said.
  expect(childFlowProblems("run", { type: "subflow", flow: "orders/gone" }, undefined)).toEqual([]);
});

test("a result's type is said in a word, and a list from the run by its length", () => {
  expect(resultWords({ kind: "double" })).toBe("number");
  expect(resultWords({ kind: "string" })).toBe("text");
  expect(resultWords({ kind: "any" })).toBe("unknown");
  expect(resultWords(undefined)).toBe("unknown");
  expect(resultWords({ kind: "list", item: { kind: "double" } }, [1, 2, 3])).toBe("list of 3");
  expect(resultWords({ kind: "list", item: { kind: "double" } })).toBe("list of number");
});

test("Join lists what arrives and what the run did with each, and how to go on at the first (#156)", () => {
  const { unmount } = render(
    <JoinArrivals
      ran
      arrivals={[
        { from: "left", kind: "Script", route: "taken" },
        { from: "right", kind: "Branch", by: "big", route: "dead" },
        { from: "late", kind: "Wait" },
      ]}
    />,
  );
  const list = screen.getByRole("list", { name: "Paths it waits for" });
  expect(within(list).getByText(/taken in this run/)).toBeTruthy();
  expect(within(list).getByText(/skipped in this run/)).toBeTruthy();
  expect(within(list).getByText(/still open in this run/)).toBeTruthy();
  unmount();
  render(
    <JoinArrivals ran={false} arrivals={[{ from: "each", kind: "For each", type: "foreach" }]} />,
  );
  expect(within(screen.getByRole("list")).getByText("connected")).toBeTruthy();
  expect(
    screen.getByText(
      "To go on as soon as one path arrives, connect the paths straight to the next step.",
    ),
  ).toBeTruthy();
  // There is no "first to arrive" mode, and no button to fix anything.
  expect(screen.queryByText(/first to arrive/i)).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});

test("a join with one path is a problem, in the drawer's words; with none, nothing leads to it", () => {
  const nodes = {
    start: { type: "trigger", trigger: { type: "manual" } },
    each: { type: "foreach", items: "[1]", script: "a/b" },
    join: { type: "join" },
  } as never;
  expect(
    problemsOf(nodes, [
      { from: "start", to: "each" },
      { from: "each", to: "join" },
    ] as never),
  ).toContain(JOIN_PROBLEM);
  expect(JOIN_PROBLEM).toBe("A join needs two or more paths. With one, it does nothing.");
  const none = problemsOf(nodes, [{ from: "start", to: "each" }] as never);
  expect(none).toContain("Nothing leads to join.");
  expect(none).not.toContain(JOIN_PROBLEM);
});

test("Fail says nothing can follow it, and shows where its message will be read", () => {
  render(<FailInput message="'Out of stock'" onChange={() => {}} />);
  expect(screen.getByText(/Nothing can follow this step/)).toBeTruthy();
  expect(screen.getByRole("region", { name: "What Operate shows" })).toBeTruthy();
});

test("a case is renamed when Enter is pressed, not on each key, and a taken name is refused (FLW-08)", () => {
  const onChange = vi.fn();
  const cases = [
    { name: "a", when: "true" },
    { name: "ab", when: "true" },
  ];
  render(<CasesEditor cases={cases} onChange={onChange} />);
  fireEvent.click(screen.getByRole("button", { name: /^a\b/ }));
  const name = screen.getByLabelText("Name") as HTMLInputElement;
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
  fireEvent.click(screen.getByRole("button", { name: /^a\b/ }));
  const name = screen.getByLabelText("Name") as HTMLInputElement;
  fireEvent.change(name, { target: { value: "otherwise" } });
  fireEvent.submit(name.closest("form") as HTMLFormElement);
  expect(onChange).not.toHaveBeenCalled();
  expect(screen.getByText(/way out when no case holds/)).toBeTruthy();
  expect(screen.queryByText(/already used/)).toBeNull();
});
