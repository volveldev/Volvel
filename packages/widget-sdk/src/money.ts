import type { ValueFormat } from "./index.js";
import { usableLocale } from "./locale.js";

/** What a column says of itself: enough to know whether it holds money. */
export interface MoneyColumn {
  type?: string | undefined;
  description?: string | undefined;
}

/**
 * How a number column is money, as its table says it: what its definition holds ("What is owed,
 * in cents.", "The price in euros"). Cents (or minor units) are kept as whole cents; the other
 * words are money kept in whole units. `undefined` for a column that does not say so, and for
 * one that is not a number. The one rule the table, list, detail, form and the builder share.
 */
export function moneyFormatOf(column: MoneyColumn | undefined): ValueFormat | undefined {
  if (!column || (column.type !== "integer" && column.type !== "number")) return undefined;
  const words = column.description ?? "";
  const found = /\b(cents|minor units?|money|currency|dollars|euros|pounds)\b/i.exec(words);
  if (!found) return undefined;
  const named = (found[1] as string).toLowerCase();
  const currency = named === "euros" ? "EUR" : named === "pounds" ? "GBP" : "USD";
  return {
    style: "currency",
    currency,
    minorUnits: /\b(cents|minor units?)\b/i.test(words),
  };
}

/** The format a column is drawn in: the widget's own, else what its table says it holds. */
export const formatOfColumn = (
  own: ValueFormat | undefined,
  column: MoneyColumn | undefined,
): ValueFormat | undefined => own ?? moneyFormatOf(column);

/** The marks a locale writes numbers with: its decimal mark and its grouping mark. */
function marks(locale: string | undefined): { decimal: string; group: string } {
  const parts = new Intl.NumberFormat(usableLocale(locale)).formatToParts(1234567.5);
  return {
    decimal: parts.find((one) => one.type === "decimal")?.value ?? ".",
    group: parts.find((one) => one.type === "group")?.value ?? ",",
  };
}

/** How an amount is read: whether it is kept in cents, the currency its problems are worded in, and the reader's locale. */
export interface MoneyOptions {
  /** The column keeps cents (the default for money): 12345 is 123.45. `false`: whole units. */
  minorUnits?: boolean | undefined;
  /** An ISO 4217 code, for the words of a problem. */
  currency?: string | undefined;
  /** The person's locale; the browser's when left out. */
  locale?: string | undefined;
}

const CURRENCY_WORDS: Record<string, string> = {
  USD: "dollars and cents",
  EUR: "euros and cents",
  GBP: "pounds and pence",
  CAD: "dollars and cents",
  AUD: "dollars and cents",
};

/** Short names that people write and `Intl` does not know. */
const SHORT_NAMES: Record<string, string> = { INR: "rs", CHF: "fr" };

/** Whether what is typed with an amount is of its currency: "USD", "US$", "$", "euros", "kr". */
function namesItsCurrency(text: string, options: MoneyOptions): boolean {
  const lettersOf = (one: string) => (one.toLowerCase().match(/\p{L}+/gu) ?? []) as string[];
  const typed = lettersOf(text).join("");
  const signsOf = (one: string) => one.normalize("NFKC").match(/\p{Sc}/gu) ?? [];
  const signs = signsOf(text);
  if (text.includes("%")) return false;
  if (typed === "" && signs.length === 0) return true;
  const currency = options.currency ?? "USD";
  try {
    const written = (["code", "symbol", "narrowSymbol", "name"] as const).flatMap(
      (currencyDisplay) => {
        const style = { style: "currency", currency, currencyDisplay } as const;
        const format = new Intl.NumberFormat(usableLocale(options.locale), {
          ...style,
          maximumFractionDigits: 0,
        });
        // One and several: "dollar" and "dollars".
        return [1, 5].map(
          (amount) =>
            format.formatToParts(amount).find((one) => one.type === "currency")?.value ?? "",
        );
      },
    );
    const own = written.flatMap(signsOf);
    if (!signs.every((sign) => own.includes(sign))) return false;
    if (typed === "" || SHORT_NAMES[currency] === typed) return true;
    // "US$" and "C$": the start of the code, with its sign.
    if (signs.length > 0 && currency.toLowerCase().startsWith(typed)) return true;
    return written.some((name) => {
      const words = lettersOf(name);
      return words.join("") === typed || words.includes(typed);
    });
  } catch {
    // Not a code of a currency: nothing is known of how it is written.
    return true;
  }
}

const escaped = (mark: string) => mark.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** How many decimals a currency is written with: 2 for dollars, none for yen, 3 for dinars. */
function decimalsOf(currency: string | undefined): number {
  try {
    const { maximumFractionDigits } = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency ?? "USD",
    }).resolvedOptions();
    return maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/**
 * How many decimals an amount may have. Two, or the three of a dinar: a column can hold a part of a
 * yen or a forint, which the currency itself is written without. Hundredths have two.
 */
const placesOf = (options: MoneyOptions) =>
  options.minorUnits === false ? Math.max(2, decimalsOf(options.currency)) : 2;
const exampleOf = (options: MoneyOptions) =>
  `123${marks(options.locale).decimal}${"4567890".slice(0, placesOf(options))}`;
const notAnAmount = (options: MoneyOptions): { ok: false; message: string } => ({
  ok: false,
  message: `Enter an amount like ${exampleOf(options)}.`,
});

/** `text` without the characters at its end that `drop` says to drop. */
const trimEnd = (text: string, drop: (character: string) => boolean) => {
  let end = text.length;
  while (end > 0 && drop(text[end - 1] as string)) end--;
  return text.slice(0, end);
};

/** The sign, whole part and decimals of a number typed with the reader's own marks, or nothing. */
function partsOf(
  text: string,
  locale: string | undefined,
): { sign: 1 | -1; whole: string; fraction: string } | undefined {
  const { decimal, group } = marks(locale);
  const shape = new RegExp(
    `^([-+]?)((?:\\d{1,3}(?:${escaped(group)}\\d{3})+|\\d*)(?:${escaped(decimal)}\\d*)?)$`,
  );
  const found = shape.exec(text);
  if (!found || !/\d/.test(found[2] as string)) return undefined;
  const [whole = "", fraction = ""] = (found[2] as string)
    .replace(new RegExp(escaped(group), "g"), "")
    .split(decimal);
  return { sign: found[1] === "-" ? -1 : 1, whole: whole === "" ? "0" : whole, fraction };
}

/**
 * A plain number a person typed with the marks of their locale: "12.5", or "12,5" where a comma is
 * written. A percent sign after it is not part of it. Nothing typed is `undefined`, and what is no
 * number ("abc", "0x10") is `null`.
 */
export function parseNumber(text: string, locale?: string): number | null | undefined {
  const bare = text.replace(/\s/g, "").replace(/%$/, "");
  if (bare === "") return undefined;
  const found = partsOf(bare, locale);
  if (!found) return null;
  const value = found.sign * Number(`${found.whole}.${found.fraction || "0"}`);
  return Number.isFinite(value) ? value + 0 : null;
}

/** A number as `parseNumber` reads it back: every digit, the reader's decimal mark, no grouping. */
export function numberText(value: number, locale?: string): string {
  return new Intl.NumberFormat("en-US", { useGrouping: false, maximumSignificantDigits: 17 })
    .format(Number(value.toPrecision(15)))
    .replace(".", marks(locale).decimal);
}

/**
 * Why an amount with too many decimals is not read. "10.000" is ten thousand to some and ten to
 * others, so it is never guessed: both are named, and how to write each.
 */
function tooFine(
  text: string,
  { sign, whole, fraction }: { sign: 1 | -1; whole: string; fraction: string },
  options: MoneyOptions,
): { ok: false; message: string } {
  const places = placesOf(options);
  const kind = places === 2 ? CURRENCY_WORDS[options.currency ?? "USD"] : undefined;
  const most = `at most ${places === 2 ? "two" : places} decimal places${kind ? ` (${kind})` : ""}, like ${exampleOf(options)}`;
  const { decimal, group } = marks(options.locale);
  const thousands = fraction.length === 3 && /^[1-9]\d{0,2}$/.test(whole) && !text.includes(group);
  if (!thousands) return { ok: false, message: `Write ${most}.` };
  const minus = sign === -1 ? "-" : "";
  const part = trimEnd(fraction, (digit) => digit === "0");
  const small = `${minus}${whole}${part ? `${decimal}${part}` : ""}`;
  return {
    ok: false,
    message: `This can mean ${minus}${whole}${group}${fraction} or ${small}. Write ${minus}${whole}${fraction} for the first. For the second, write ${most}.`,
  };
}

/**
 * An amount a person typed, read as the column keeps it, with no float error: "123.45" or, where
 * a comma is written, "123,45", is 12345 cents. Empty is no amount. More decimals
 * than two (three for dinars), or text that is not an amount, is a problem in words, not a guess.
 */
export function parseMoney(
  text: string,
  options: MoneyOptions = {},
): { ok: true; value: number | undefined } | { ok: false; message: string } {
  // A symbol or code typed with the amount ("$", "USD", "Fr.") is not part of it.
  const bare = trimEnd(
    text
      .replace(/[\s  ]/g, "")
      .replace(/(\p{L})\./gu, "$1")
      .replace(/^([-+]?)[^\d.,\-+]+/, "$1"),
    (character) => !/[\d.,\-+]/.test(character),
  );
  if (!namesItsCurrency(text, options)) return notAnAmount(options);
  if (text.trim() === "") return { ok: true, value: undefined };
  const found = partsOf(bare, options.locale);
  if (!found) return notAnAmount(options);
  const places = placesOf(options);
  if (found.fraction.length > places) return tooFine(bare, found, options);
  // The digits as they were typed, so that no float error comes in. Zeros at the end say nothing.
  const fraction =
    options.minorUnits === false
      ? trimEnd(found.fraction, (digit) => digit === "0")
      : found.fraction.padEnd(2, "0");
  const digits = Number(`${found.whole}${fraction}`);
  if (!Number.isSafeInteger(digits)) {
    return { ok: false, message: "This amount has too many digits to save as you typed it." };
  }
  const value =
    found.sign * (options.minorUnits === false ? digits / 10 ** fraction.length : digits);
  return { ok: true, value: value === 0 ? 0 : value };
}

/**
 * A stored amount as it is typed: 12345 cents is "123.45", with the decimal mark of the locale and
 * the decimals of the currency ("1500" yen, "1.234" dinars). An amount that has a part of a yen is
 * written with it ("1500.55"). `minorUnits` left out means cents here, and whole units in a
 * `ValueFormat`: give it, as `amountText` does.
 */
export function moneyText(value: number, options: MoneyOptions = {}): string {
  const cents = options.minorUnits !== false;
  const places = placesOf(options);
  const unit = 10 ** places;
  const smallest = Math.round(cents ? value : value * unit);
  const { decimal } = marks(options.locale);
  // Past what a number counts exactly, its parts cannot be told by a division.
  if (!Number.isSafeInteger(smallest)) {
    return new Intl.NumberFormat("en-US", { useGrouping: false, maximumSignificantDigits: 17 })
      .format(cents ? value / 100 : value)
      .replace(".", decimal);
  }
  const abs = Math.abs(smallest);
  const whole = `${smallest < 0 ? "-" : ""}${Math.trunc(abs / unit)}`;
  if (abs % unit === 0 && decimalsOf(options.currency) === 0) return whole;
  return `${whole}${decimal}${String(abs % unit).padStart(places, "0")}`;
}
