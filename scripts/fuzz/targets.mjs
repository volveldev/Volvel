/**
 * The fuzz harnesses (#447), one for each parser of what tenants write. CONTRIBUTING.md,
 * "Fuzzing": a new parser of tenant input gets a harness here.
 */
export const HARNESSES = [
  "resources",
  "cel-sandbox",
  "markup",
  "saml",
  "theme",
  "archive",
  "egress",
  "row-rules",
  "names",
  "cel",
  "sql",
  "cron",
  "schema",
];

/** @returns {Promise<import("./harness.mjs").Harness>} */
export async function loadHarness(name) {
  if (!HARNESSES.includes(name)) {
    throw new Error(
      `There is no fuzz harness called "${name}". The harnesses: ${HARNESSES.join(", ")}.`,
    );
  }
  const harness = (await import(`./targets/${name}.mjs`)).default;
  if (harness.name !== name) throw new Error(`targets/${name}.mjs calls itself "${harness.name}".`);
  return harness;
}
