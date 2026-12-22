/**
 * The shortest text of a 32-bit float, from a text with all its digits: a Postgres before 12 writes
 * a `real` 0.1 as `0.100000001`, and a database that widens one to 64 bits as
 * `0.10000000149011612`. Postgres from 12 on writes `0.1`, and so does this: the fewest digits, from
 * six up, that read back as the same 32-bit float. No digit it held is lost.
 *
 * It imports nothing: a worker's task loads it through `@volvel/manifest/source-types`.
 */
export function float32Text(text: string): string {
  const value = Number(text);
  // A text this short has no digit to lose; `NaN` and `Infinity` are as they are.
  if (text.length <= 7 || !Number.isFinite(value)) return text;
  const single = Math.fround(value);
  for (let digits = 6; digits < 9; digits += 1) {
    const shorter = Number(single.toPrecision(digits));
    // The same number in other words (`1.6777216e+07`) is left as it was written.
    if (Math.fround(shorter) === single) return shorter === value ? text : String(shorter);
  }
  return String(Number(single.toPrecision(9)));
}
