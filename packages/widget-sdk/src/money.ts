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

/** How many decimals an amount may have: money kept in hundredths has two in every currency. */
const placesOf = (options: MoneyOptions) =>
  options.minorUnits === false ? decimalsOf(options.currency) : 2;
const exampleOf = (options: MoneyOptions) => {
  const places = placesOf(options);
  return places === 0 ? "123" : `123${marks(options.locale).decimal}${"4567890".slice(0, places)}`;
};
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
 * An amount a person typed, read as the column keeps it, with no float error: "123.45" or, where
 * a comma is written, "123,45", is 12345 cents. Empty is no amount. More than two decimals, or
 * text that is not an amount, is a problem in words, not a guess.
 */
export function parseMoney(
  text: string,
  options: MoneyOptions = {},
): { ok: true; value: number | undefined } | { ok: false; message: string } {
  // A symbol or code typed with the amount ("$", "USD") is not part of it.
  const bare = trimEnd(
    text.replace(/[\s  ]/g, "").replace(/^([-+]?)[^\d.,\-+]+/, "$1"),
    (character) => !/[\d.,\-+]/.test(character),
  );
  if (text.trim() === "") return { ok: true, value: undefined };
  const found = partsOf(bare, options.locale);
  if (!found) return notAnAmount(options);
  const places = placesOf(options);
  if (/[1-9]/.test(found.fraction.slice(places))) {
    const words =
      places === 0
        ? "Write a whole amount"
        : places === 2
          ? `Write at most two decimal places (${CURRENCY_WORDS[options.currency ?? "USD"] ?? "hundredths"})`
          : `Write at most ${places} decimal places`;
    return { ok: false, message: `${words}, like ${exampleOf(options)}.` };
  }
  const smallest = Number(`${found.whole}${found.fraction.slice(0, places).padEnd(places, "0")}`);
  if (!Number.isSafeInteger(smallest)) return notAnAmount(options);
  const value = found.sign * (options.minorUnits === false ? smallest / 10 ** places : smallest);
  return { ok: true, value: value === 0 ? 0 : value };
}

/**
 * A stored amount as it is typed: 12345 cents is "123.45", with the decimal mark of the locale and
 * the decimals of the currency ("1500" yen, "1.234" dinars). `minorUnits` left out means cents
 * here, and whole units in a `ValueFormat`: give it, as `amountText` does.
 */
export function moneyText(value: number, options: MoneyOptions = {}): string {
  const cents = options.minorUnits !== false;
  const places = placesOf(options);
  const smallest = Math.round(cents ? value : value * 10 ** places);
  const abs = Math.abs(smallest);
  const unit = 10 ** places;
  const whole = `${smallest < 0 ? "-" : ""}${Math.trunc(abs / unit)}`;
  // Yen kept in hundredths are whole yen, unless the column holds a part of one.
  if (places === 0 || (abs % unit === 0 && decimalsOf(options.currency) === 0)) return whole;
  return `${whole}${marks(options.locale).decimal}${String(abs % unit).padStart(places, "0")}`;
}
