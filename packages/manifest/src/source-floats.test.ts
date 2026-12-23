import { expect, test } from "vitest";
import { float32Text } from "./source-floats.js";

test.each([
  // As Postgres 11 writes a `real` when asked for every digit, and as a 64-bit float writes it.
  ["0.100000001", "0.1"],
  ["0.10000000149011612", "0.1"],
  ["1.00000002e+20", "100000000000000000000"],
  ["16777216", "16777216"],
  ["1234567", "1234567"],
  ["-0.200000003", "-0.2"],
  ["3.4028234663852886e+38", "3.4028235e+38"],
  ["1.401298464324817e-45", "1.4013e-45"],
  ["0", "0"],
  ["NaN", "NaN"],
  ["-Infinity", "-Infinity"],
])("%s is %s", (every, shortest) => {
  expect(float32Text(every)).toBe(shortest);
});

test("no 32-bit float is changed by it, and it is given the same text from 9 digits as from 17", () => {
  const view = new DataView(new ArrayBuffer(4));
  // Every exponent and sign, with fractions spread over their range.
  for (let bits = 0; bits < 2 ** 32; bits += 65_537 * 3) {
    view.setUint32(0, bits);
    const held = view.getFloat32(0);
    if (!Number.isFinite(held)) continue;
    const text = float32Text(String(held));
    expect(Math.fround(Number(text))).toBe(held);
    expect(Number(float32Text(held.toPrecision(9)))).toBe(Number(text));
  }
});
