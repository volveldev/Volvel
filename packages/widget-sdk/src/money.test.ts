import { describe, expect, it } from "vitest";
import {
  amountText,
  formatOfColumn,
  moneyFormatOf,
  moneyText,
  numberText,
  parseMoney,
  parseNumber,
  readAmount,
} from "./index.js";

const us = { locale: "en-US" };

describe("moneyFormatOf", () => {
  it("knows a number held in cents from its definition", () => {
    expect(moneyFormatOf({ type: "integer", description: "What is owed, in cents." })).toEqual({
      style: "currency",
      currency: "USD",
      minorUnits: true,
    });
  });
  it("knows money in whole units and its currency", () => {
    expect(moneyFormatOf({ type: "number", description: "The price in euros" })).toEqual({
      style: "currency",
      currency: "EUR",
      minorUnits: false,
    });
  });
  it("says nothing for text, or a number that does not say it is money", () => {
    expect(moneyFormatOf({ type: "text", description: "in cents" })).toBeUndefined();
    expect(moneyFormatOf({ type: "integer", description: "How many visits" })).toBeUndefined();
    expect(moneyFormatOf({ type: "integer" })).toBeUndefined();
  });
  it("lets the widget's own format win", () => {
    const own = { style: "number" } as const;
    expect(formatOfColumn(own, { type: "integer", description: "in cents" })).toBe(own);
    expect(formatOfColumn(undefined, { type: "integer", description: "in cents" })?.style).toBe(
      "currency",
    );
  });
});

describe("parseMoney", () => {
  it("reads 123.45 as 12345 cents, exactly", () => {
    expect(parseMoney("123.45", us)).toEqual({ ok: true, value: 12345 });
    // A float gives 114.99999999999999 for 1.15 * 100.
    expect(parseMoney("1.15", us)).toEqual({ ok: true, value: 115 });
    expect(parseMoney("19.99", us)).toEqual({ ok: true, value: 1999 });
    expect(parseMoney("0.07", us)).toEqual({ ok: true, value: 7 });
  });
  it("reads whole amounts, one decimal, grouping, symbols and a sign", () => {
    expect(parseMoney("65", us)).toEqual({ ok: true, value: 6500 });
    expect(parseMoney("65.5", us)).toEqual({ ok: true, value: 6550 });
    expect(parseMoney(".5", us)).toEqual({ ok: true, value: 50 });
    expect(parseMoney("1,234.50", us)).toEqual({ ok: true, value: 123450 });
    expect(parseMoney("$ 12.00", us)).toEqual({ ok: true, value: 1200 });
    expect(parseMoney("12.00 USD", us)).toEqual({ ok: true, value: 1200 });
    expect(parseMoney("12.00 US$!", us)).toEqual({ ok: true, value: 1200 });
    expect(parseMoney("-3.20", us)).toEqual({ ok: true, value: -320 });
  });
  it("is empty for nothing", () => {
    expect(parseMoney("  ", us)).toEqual({ ok: true, value: undefined });
  });
  it("is locale aware", () => {
    expect(parseMoney("123,45", { locale: "de-DE" })).toEqual({ ok: true, value: 12345 });
    expect(parseMoney("1.234,50", { locale: "de-DE" })).toEqual({ ok: true, value: 123450 });
  });
  it("refuses more than two decimals, in words", () => {
    const refused = parseMoney("12.345", { ...us, currency: "USD" });
    expect(refused.ok).toBe(false);
    expect(refused.ok === false && refused.message).toMatch(
      /two decimal places \(dollars and cents\)/,
    );
  });
  it("refuses what is not an amount, and does not guess a comma", () => {
    expect(parseMoney("abc", us).ok).toBe(false);
    expect(parseMoney("12,5", us).ok).toBe(false);
    expect(parseMoney("1.2.3", us).ok).toBe(false);
    expect(parseMoney("-", us).ok).toBe(false);
  });
  it("takes the words of its own currency beside the amount, and no other letters", () => {
    for (const text of ["12 dollars", "1 dollar", "US$12", "USD 12", "$12"]) {
      expect(parseMoney(text, us).ok).toBe(true);
    }
    expect(parseMoney("12 kr", { ...us, currency: "SEK" })).toEqual({ ok: true, value: 1200 });
    expect(parseMoney("12 zł", { locale: "pl-PL", currency: "PLN" }).ok).toBe(true);
    expect(parseMoney("$12", { ...us, currency: "CAD" }).ok).toBe(true);
    expect(parseMoney("€12", { ...us, currency: "EUR" }).ok).toBe(true);
    for (const text of ["12abc", "abc12", "12 EUR", "12o", "12 cents", "€12", "£12", "12%"]) {
      expect(parseMoney(text, us)).toEqual({ ok: false, message: "Enter an amount like 123.45." });
    }
  });
  it("says that an amount has too many digits, and takes the most that is kept as typed", () => {
    const message = "This amount has too many digits to save as you typed it.";
    expect(parseMoney("12345678901234567890.50", us)).toEqual({ ok: false, message });
    expect(parseMoney("90071992547409.92", us)).toEqual({ ok: false, message });
    expect(parseMoney("90071992547409.91", us)).toEqual({ ok: true, value: 9007199254740991 });
  });
  it("refuses the sign of another currency in every column", () => {
    expect(parseMoney("$12", { ...us, currency: "EUR" }).ok).toBe(false);
    expect(parseMoney("US$12", { ...us, currency: "CAD" }).ok).toBe(false);
  });
  it("does not read the dot of a short name as a decimal mark", () => {
    for (const [text, currency] of [
      ["Rs. 12", "INR"],
      ["Rs 12", "INR"],
      ["Fr. 12", "CHF"],
      ["12 Fr.", "CHF"],
    ] as const) {
      expect(parseMoney(text, { ...us, currency })).toEqual({ ok: true, value: 1200 });
    }
  });
  it("does not judge the letters of a code that is no currency", () => {
    expect(parseMoney("12 pts", { ...us, currency: "POINTS" })).toEqual({ ok: true, value: 1200 });
  });
  it("keeps whole units when the column does", () => {
    expect(parseMoney("12.5", { ...us, minorUnits: false })).toEqual({ ok: true, value: 12.5 });
  });
});

describe("moneyText", () => {
  it("writes cents as they are typed", () => {
    expect(moneyText(12345, { locale: "en-US" })).toBe("123.45");
    expect(moneyText(6500, { locale: "en-US" })).toBe("65.00");
    expect(moneyText(-5, { locale: "en-US" })).toBe("-0.05");
    expect(moneyText(12345, { locale: "de-DE" })).toBe("123,45");
    expect(moneyText(12.5, { locale: "en-US", minorUnits: false })).toBe("12.50");
  });
  it("round trips", () => {
    for (const cents of [0, 1, 99, 100, 123456789]) {
      expect(parseMoney(moneyText(cents, { locale: "fr-FR" }), { locale: "fr-FR" })).toEqual({
        ok: true,
        value: cents,
      });
    }
  });
});

describe("a currency without two decimals", () => {
  const yen = { locale: "en-US", currency: "JPY", minorUnits: false };
  const dinars = { locale: "en-US", currency: "KWD", minorUnits: false };
  it("is written and read with its own decimals", () => {
    expect(moneyText(1500, yen)).toBe("1500");
    expect(parseMoney("1,500", yen)).toEqual({ ok: true, value: 1500 });
    expect(parseMoney("1500.00", yen)).toEqual({ ok: true, value: 1500 });
    expect(moneyText(1.234, dinars)).toBe("1.234");
    expect(parseMoney("1.234", dinars)).toEqual({ ok: true, value: 1.234 });
    expect(parseMoney("-0.5", dinars)).toEqual({ ok: true, value: -0.5 });
  });
  it("writes a part of a unit, and takes one, where the currency has none", () => {
    for (const currency of ["JPY", "HUF", "IDR", "PKR", "COP", "KRW"]) {
      const whole = { ...yen, currency };
      expect(moneyText(1500.55, whole)).toBe("1500.55");
      expect(moneyText(-0.5, whole)).toBe("-0.50");
      expect(parseMoney("1500.55", whole)).toEqual({ ok: true, value: 1500.55 });
      expect(moneyText(1500, whole)).toBe("1500");
    }
    expect(moneyText(1500.5, { ...yen, locale: "de-DE" })).toBe("1500,50");
  });
  it("says how many it may have", () => {
    expect(parseMoney("0.505", yen)).toEqual({
      ok: false,
      message: "Write at most two decimal places, like 123.45.",
    });
    expect(parseMoney("1.2345", dinars)).toEqual({
      ok: false,
      message: "Write at most 3 decimal places, like 123.456.",
    });
  });
  it("has two when it is kept in hundredths, and yen are still written whole", () => {
    const kept = { ...yen, minorUnits: true };
    expect(moneyText(150000, kept)).toBe("1500");
    expect(moneyText(150050, kept)).toBe("1500.50");
    expect(parseMoney("1500", kept)).toEqual({ ok: true, value: 150000 });
    expect(moneyText(123, { ...dinars, minorUnits: true })).toBe("1.23");
  });
});

describe("an amount that can mean thousands or a part", () => {
  const said = (text: string, options: Parameters<typeof parseMoney>[1]) => {
    const read = parseMoney(text, options);
    return read.ok ? `kept as ${read.value}` : read.message;
  };
  it("is refused in every currency with two decimals or none, with both meanings", () => {
    for (const minorUnits of [true, false]) {
      for (const currency of ["USD", "JPY", "HUF"]) {
        expect(said("10.000", { ...us, currency, minorUnits })).toMatch(
          /^This can mean 10,000 or 10\. Write 10000 for the first\. For the second, write at most two decimal places/,
        );
      }
    }
    expect(said("1,500", { locale: "de-DE", currency: "EUR" })).toBe(
      "This can mean 1.500 or 1,5. Write 1500 for the first. For the second, write at most two decimal places (euros and cents), like 123,45.",
    );
    expect(said("-12.345", us)).toMatch(/^This can mean -12,345 or -12\.345\. Write -12345 /);
  });
  it("has one meaning where the thousands are marked, or nothing stands before the mark", () => {
    for (const text of ["1,234.500", "0.500", "1234.500", "1.0000"]) {
      expect(said(text, us)).toMatch(/^Write at most two decimal places/);
    }
  });
});

describe("an amount past what a number counts in cents", () => {
  const whole = { ...us, minorUnits: false };
  it("is written with its digits, and is never read as another", () => {
    expect(moneyText(1e21, whole)).toBe("1000000000000000000000");
    expect(moneyText(123456789012345.67, whole)).toBe("123456789012345.67");
    for (const value of [1e13, 1e15, 1e21, 123456789012345.67, 9007199254740991]) {
      for (const currency of ["USD", "JPY", "KWD"]) {
        const options = { ...whole, currency };
        const read = parseMoney(moneyText(value, options), options);
        if (read.ok) expect(read.value).toBe(value);
      }
    }
    expect(parseMoney("99999999999999", whole)).toEqual({ ok: true, value: 99999999999999 });
  });
});

describe("a plain number", () => {
  it("is read with the marks of the reader", () => {
    expect(parseNumber("12.5", "en-US")).toBe(12.5);
    expect(parseNumber("12,5", "de-DE")).toBe(12.5);
    expect(parseNumber("1.234,5 %", "de-DE")).toBe(1234.5);
    expect(numberText(12.5, "de-DE")).toBe("12,5");
    expect(numberText(1e-7, "en-US")).toBe("0.0000001");
  });
  it("is nothing for an empty text or a sign alone, and refuses what is no number", () => {
    expect(parseNumber("%")).toBeUndefined();
    expect(parseNumber(" ")).toBeUndefined();
    for (const text of ["0x10", "1e5", "abc", "-", "5%%"]) {
      expect(parseNumber(text, "en-US")).toBeNull();
    }
  });
});

describe("an amount in a format", () => {
  it("is in whole units unless the format says cents, both ways", () => {
    for (const format of [
      { style: "currency" },
      { style: "currency", minorUnits: false },
    ] as const) {
      expect(amountText(250, format)).toBe("250.00");
      expect(readAmount("250", format)).toEqual({ value: 250 });
    }
    expect(amountText(250, { style: "currency", minorUnits: true })).toBe("2.50");
    expect(readAmount("2.50", { style: "currency", minorUnits: true })).toEqual({ value: 250 });
  });
  it("reads a percent sign alone as nothing", () => {
    expect(readAmount("%", { style: "percent" })).toEqual({ value: null });
    expect(readAmount("0x10", { style: "percent" })).toEqual({ wrong: "Enter a number." });
  });
});
