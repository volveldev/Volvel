// @vitest-environment happy-dom

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { TextAreaField } from "@volvel/ui";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";
import { show } from "../testing.tsx";
import { BeautifyJson } from "./Beautify.tsx";

afterEach(cleanup);

function Box({ start, seen }: { start: string; seen: string[] }) {
  const [text, setText] = useState(start);
  const change = (next: string) => {
    seen.push(next);
    setText(next);
  };
  return (
    <BeautifyJson value={text} onChange={change}>
      <TextAreaField name="schema" label="Schema" value={text} onChange={change} />
    </BeautifyJson>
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
