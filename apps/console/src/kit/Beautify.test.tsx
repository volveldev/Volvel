// @vitest-environment happy-dom

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { CodeField } from "@volvel/ui";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";
import { show } from "../testing.tsx";

afterEach(cleanup);

function Box({ start, seen }: { start: string; seen: string[] }) {
  const [text, setText] = useState(start);
  const change = (next: string) => {
    seen.push(next);
    setText(next);
  };
  return (
    <CodeField
      name="schema"
      label="Schema"
      hint="As JSON Schema."
      language="json"
      value={text}
      onChange={change}
    />
  );
}

test("Beautify indents the JSON, by the button and by Shift+Alt+F", () => {
  const seen: string[] = [];
  show(<Box start='{"type":"object","required":["a"]}' seen={seen} />);
  fireEvent.click(screen.getByRole("button", { name: "Beautify" }));
  const laid = '{\n  "type": "object",\n  "required": [\n    "a"\n  ]\n}';
  expect(seen.at(-1)).toBe(laid);
  expect((screen.getByRole("textbox", { name: "Schema" }) as HTMLTextAreaElement).value).toBe(laid);
  // Laid out already: nothing to do, and it says so.
  expect(screen.getByRole("button", { name: "Beautify" })).toHaveProperty("disabled", true);

  cleanup();
  const keyed: string[] = [];
  show(<Box start='{"a":1}' seen={keyed} />);
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Schema" }), {
    code: "KeyF",
    key: "F",
    shiftKey: true,
    altKey: true,
  });
  expect(keyed.at(-1)).toBe('{\n  "a": 1\n}');
});

test("JSON that does not parse: Beautify is off", () => {
  show(<Box start='{"a": ' seen={[]} />);
  expect(screen.getByRole("button", { name: "Beautify" })).toHaveProperty("disabled", true);
});

test("the console's code field is tied to its label and its hint, and a disabled one offers no Beautify", () => {
  show(<Box start="{}" seen={[]} />);
  const box = screen.getByLabelText("Schema");
  expect(box.getAttribute("name")).toBe("schema");
  expect(document.getElementById(box.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
    "As JSON Schema.",
  );
  cleanup();
  show(<CodeField name="x" label="X" language="json" value="{}" disabled />);
  expect(screen.queryByRole("button", { name: "Beautify" })).toBeNull();
});
