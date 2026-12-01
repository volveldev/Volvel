/** The part of a summary input this reads. */
type Summary = {
  breakdowns: readonly string[];
  values: readonly string[];
  rows: readonly Record<string, unknown>[];
};

/**
 * How many visits the summary counts for a clinic. The columns are the ones its first breakdown
 * and its first value are called, because a builder who chooses the data in the inspector names
 * them as they like ("Count", not "visits"). A visit points to its clinic, so a breakdown by the
 * clinic column holds the clinic's row ID; one by a column of text holds its code. Either names it.
 */
export function bookedFor(visits: Summary | undefined, clinic: string | readonly string[]): number {
  const by = visits?.breakdowns[0];
  const value = visits?.values[0];
  if (!visits || !by || !value) return 0;
  const names: readonly unknown[] = typeof clinic === "string" ? [clinic] : clinic;
  const row = visits.rows.find((candidate) => names.includes(candidate[by]));
  return Number(row?.[value] ?? 0);
}
