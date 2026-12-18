import { describe, expect, test } from "vitest";
import { type FormTrigger, isEmailAddress, readFormAnswer } from "./form.js";

const timed = (run: () => unknown) => {
  const start = performance.now();
  run();
  return performance.now() - start;
};

/** Texts, and whether each has the shape of an email address. */
const EMAIL_CASES = [
  ["", false],
  ["a", false],
  ["a@b", false],
  ["a@b.c", true],
  ["ada@example.com", true],
  ["ada.lovelace+notes@mail.example.co.uk", true],
  ["@example.com", false],
  ["ada@", false],
  ["ada@.com", false],
  ["ada@example.", false],
  ["ada@example..com", true],
  ["ada@.example.com", true],
  ["a@.b.c", true],
  ["a@b..", true],
  ["a@..b", true],
  ["a@b.c.", true],
  [".a@b.c", true],
  ["a.@b.c", true],
  ["ada@@example.com", false],
  ["ada@exa@mple.com", false],
  ["ada @example.com", false],
  ["ada@example .com", false],
  [" ada@example.com", false],
  ["ada@example.com ", false],
  ["ada@example.com\n", false],
  ["ada\t@example.com", false],
  ["ada@exam\u00a0ple.com", false],
  ["ada@exam\u2028ple.com", false],
  ["ada@exam\ufeffple.com", false],
  ["ada@exam\u200bple.com", true],
  ["ada@exam\u3000ple.com", false],
  ["ada@example.c\u0085", true],
  ["émile@exämple.fr", true],
  ["ada@例え.jp", true],
  ["ada@[127.0.0.1]", true],
  ["ada@localhost", false],
  ["a@b.😀", true],
  ['"quoted name"@example.com', false],
] as const;

describe("an email address in a form", () => {
  test("the check takes an address with one @, a dot after it and no white space", () => {
    for (const [text, taken] of EMAIL_CASES) expect(isEmailAddress(text), text).toBe(taken);
  });

  test("an answer of 200 KB is checked in under 500 ms", () => {
    const answer = `a@${"a.".repeat(100_000)}@`;
    const form: FormTrigger = {
      title: "Contact",
      fields: [{ name: "email", label: "Email", type: "email" }],
    };
    let read: ReturnType<typeof readFormAnswer> | undefined;
    expect(timed(() => (read = readFormAnswer(form, { email: answer })))).toBeLessThan(500);
    expect(read?.problems.email).toBe("Give an email address.");
    expect(readFormAnswer(form, { email: "ada@example.com" }).input.email).toBe("ada@example.com");
    expect(timed(() => isEmailAddress(answer))).toBeLessThan(500);
    expect(isEmailAddress(answer)).toBe(false);
  });
});
