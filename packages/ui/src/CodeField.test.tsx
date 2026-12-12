// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { CodeField, CodeInputHost, type CodeInputProps } from "./CodeField.tsx";

afterEach(cleanup);

test("without a host, the code is a monospaced text box tied to its label, hint and error", () => {
  const seen: string[] = [];
  render(
    <CodeField
      name="payload"
      label="Payload"
      hint="As JSON."
      error="Not JSON."
      language="json"
      value="{"
      required
      onChange={(next) => seen.push(next)}
    />,
  );
  const box = screen.getByRole("textbox", { name: "Payload" }) as HTMLTextAreaElement;
  expect(box.className).toContain("font-mono");
  expect(box.name).toBe("payload");
  expect(box.required).toBe(true);
  expect(box.getAttribute("aria-invalid")).toBe("true");
  const said = (box.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent);
  expect(said).toEqual(["As JSON.", "Not JSON."]);
  fireEvent.change(box, { target: { value: "{}" } });
  expect(seen).toEqual(["{}"]);
  // An app is given no Beautify: that is the host's.
  expect(screen.queryByRole("button")).toBeNull();
});

test("a host's editor is drawn in its place, given the field", () => {
  const given: CodeInputProps[] = [];
  const Host = (props: CodeInputProps) => {
    given.push(props);
    return <div id={props.id} data-host="" />;
  };
  render(
    <CodeInputHost.Provider value={Host}>
      <CodeField name="cert" label="Certificate" language="pem" value="" rows={5} readOnly />
    </CodeInputHost.Provider>,
  );
  const last = given.at(-1);
  expect(last?.language).toBe("pem");
  expect(last?.rows).toBe(5);
  expect(last?.readOnly).toBe(true);
  expect(last?.beautify).toBe(false);
  expect(screen.getByText("Certificate").closest("label")?.htmlFor).toBe(last?.id);
});
