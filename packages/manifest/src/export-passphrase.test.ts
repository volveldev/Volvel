import { expect, test } from "vitest";
import { passphraseHeaders, passphraseOf } from "./export-passphrase.js";

const lower = (headers: Record<string, string>) =>
  Object.fromEntries([...new Headers(headers)].map(([name, value]) => [name, value]));

test("any passphrase that an export takes arrives as it was", () => {
  for (const passphrase of [
    "correct horse battery",
    "crème brûlée à Zürich",
    "правильная лошадь",
    "zażółć gęślą jaźń",
    " a space at each end ",
    "a tab\tand a line\n",
    "100% %D0%BF +&=",
    "日本語のパスフレーズ🙂🙂🙂",
  ]) {
    // `Headers` refuses and trims as a request does.
    expect(passphraseOf(lower(passphraseHeaders(passphrase)))).toBe(passphrase);
  }
  expect(passphraseOf(lower(passphraseHeaders("half a pair \ud83d")))).toBe("half a pair \ufffd");
});

test("an older instance is sent the plain header, when that can carry the passphrase", () => {
  const plain = (passphrase: string) => passphraseHeaders(passphrase)["x-export-passphrase"];
  expect(plain("correct horse battery")).toBe("correct horse battery");
  expect(plain("crème brûlée")).toBe("crème brûlée");
  for (const other of ["a space at the end ", " at the start", "лошадь", "a\nline"]) {
    expect(plain(other), other).toBeUndefined();
  }
});

test("an older client's plain header is read as it is, and no passphrase is none", () => {
  expect(passphraseOf({ "x-export-passphrase": "100%25" })).toBe("100%25");
  expect(passphraseOf(passphraseHeaders(""))).toBeUndefined();
  expect(passphraseOf({ "x-export-passphrase": "" })).toBeUndefined();
  expect(() => passphraseOf({ "x-export-passphrase-encoded": "%" })).toThrow();
});
