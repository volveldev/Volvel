// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { type ComponentProps, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { MoneyField, TextAreaField, TextField } from "./Fields.tsx";

afterEach(cleanup);

test("w-limits 1: a limit is said at the field, near it and past it, and typed text is never cut", () => {
  const seen: string[] = [];
  const { rerender } = render(
    <TextField name="n" label="Name" maxLength={10} value="short" onChange={(v) => seen.push(v)} />,
  );
  const box = screen.getByLabelText("Name") as HTMLInputElement;
  // No native limit that would cut a paste in silence.
  expect(box.hasAttribute("maxlength")).toBe(false);
  expect(document.querySelector("[data-field-count]")).toBeNull();
  rerender(<TextField name="n" label="Name" maxLength={10} value="123456789" />);
  expect(document.querySelector("[data-field-count]")?.textContent).toBe("9 of 10");
  rerender(
    <TextField
      name="n"
      label="Name"
      maxLength={10}
      value="12345678901234"
      onChange={(v) => seen.push(v)}
    />,
  );
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("12345678901234");
  expect(screen.getByRole("alert").textContent).toBe("Use at most 10 characters. This is 14.");
  fireEvent.input(box, { target: { value: "pasted past the limit" } });
  expect(seen.at(-1)).toBe("pasted past the limit");
});

test("w-limits 1: a text area says its limit the same way", () => {
  render(<TextAreaField name="d" label="About" maxLength={5} value="abcdefg" />);
  expect(screen.getByLabelText("About").hasAttribute("maxlength")).toBe(false);
  expect(screen.getByRole("alert").textContent).toBe("Use at most 5 characters. This is 7.");
});

test("a label that already says (optional) is not marked optional a second time", () => {
  render(
    <>
      <TextField name="a" label="Note (optional)" required={false} value="" onChange={() => {}} />
      <TextField name="b" label="Title" required={false} value="" onChange={() => {}} />
    </>,
  );
  // The mark is seen, not read; one field draws it and the other, which says it in words, does not.
  expect(document.body.textContent?.match(/optional/g)).toHaveLength(2);
  const marks = [...document.querySelectorAll('[aria-hidden="true"]')].filter(
    (one) => one.textContent === "optional",
  );
  expect(marks).toHaveLength(1);
});

// #1319: a currency with no sign of its own showed its code before the box and after it.
test.each([
  ["KWD", "KWD"],
  ["kwd", "kwd"],
  ["USD", "$USD"],
  ["EUR", "€EUR"],
])("a money field in %s shows %s beside its box", (currency, beside) => {
  render(<MoneyField name="price" label="Price" currency={currency} />);
  expect(screen.getByLabelText("Price").parentElement?.textContent).toBe(beside);
});

describe("a one-line field that is given a text of several lines", () => {
  const seen: string[] = [];
  /** A field as a form holds it: what is typed comes back as its value. */
  function Held({ first, ...rest }: { first: string } & Partial<ComponentProps<typeof TextField>>) {
    const [value, setValue] = useState(first);
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          sent();
        }}
      >
        <TextField
          name="n"
          label="Note"
          {...rest}
          value={value}
          onChange={(next) => {
            seen.push(next);
            setValue(next);
          }}
        />
        <button type="button" onClick={() => setValue("Another")}>
          Another
        </button>
      </form>
    );
  }
  const sent = vi.fn();
  const box = () => screen.getByLabelText("Note") as HTMLInputElement | HTMLTextAreaElement;
  const type = (value: string) => fireEvent.input(box(), { target: { value } });
  afterEach(() => {
    seen.length = 0;
    sent.mockClear();
  });

  test("shows the lines, and a letter more keeps them", () => {
    render(<Held first={"Line one\nLine two"} />);
    expect(box().value).toBe("Line one\nLine two");
    type(`${box().value}!`);
    expect(seen).toEqual(["Line one\nLine two!"]);
  });

  test("gives a text from Windows its own line breaks back", () => {
    render(<Held first={"Line one\r\nLine two"} />);
    expect(box().value).toBe("Line one\nLine two");
    type("Line one\nLine two!");
    type("Line one\nLine two");
    expect(seen).toEqual(["Line one\r\nLine two!", "Line one\r\nLine two"]);
  });

  test("keeps its box, and the focus, when the last line break is taken out", () => {
    render(<Held first={"Line one\nLine two"} />);
    const before = box();
    before.focus();
    type("Line oneLine two");
    type("");
    type("New");
    expect(box()).toBe(before);
    expect(document.activeElement).toBe(before);
    // Another value from outside is a new text, on one line again.
    fireEvent.click(screen.getByText("Another"));
    expect(box().tagName).toBe("INPUT");
    expect(box().value).toBe("Another");
  });

  test("keeps the hint, the error, the count, and what may not be typed in", () => {
    render(
      <Held first={"One\nTwo"} hint="Say why" error="Not that" showCount maxLength={50} readOnly />,
    );
    expect(box().tagName).toBe("TEXTAREA");
    expect((box() as HTMLTextAreaElement).readOnly).toBe(true);
    expect(screen.getByRole("alert").textContent).toBe("Not that");
    expect(screen.getByText("Say why")).toBeTruthy();
    expect(document.querySelector("[data-field-count]")?.textContent).toBe("7 of 50");
  });

  test("a text of one line, a password, an email, and a field with its own Enter stay one line", () => {
    const own = [
      { first: "One line" },
      { first: "One\nTwo", type: "password" },
      { first: "One\nTwo", type: "email" },
      { first: "One\nTwo", onKeyDown: () => undefined },
    ] as const;
    for (const props of own) {
      render(<Held {...props} />);
      expect(box().tagName).toBe("INPUT");
      cleanup();
    }
  });
});
