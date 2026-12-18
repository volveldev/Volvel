import { generateKeyPairSync } from "node:crypto";
import fc from "fast-check";
import { afterAll, describe, expect, test } from "vitest";
import { PropertyFailure } from "./harness.mjs";
import { open, seal } from "./seal.mjs";
import { HARNESSES, loadHarness } from "./targets.mjs";

/**
 * #447: a short run of every fuzz harness, so that none can rot. Each replays its seeds, then
 * tries a fixed number of inputs that fast-check makes from a fixed seed: the same inputs on every
 * run, so a failure here is the parser's, never luck. The long, coverage-guided runs are
 * `pnpm fuzz` and the weekly Fuzz workflow (CONTRIBUTING.md, "Fuzzing").
 */
const SEED = 447;
// Longer inputs than fast-check's default, which reach further into a parser.
fc.configureGlobal({ baseSize: "medium" });
const loaded = [];
afterAll(async () => {
  for (const harness of loaded) await harness.close?.();
});

describe.each(HARNESSES)("the %s harness", (name) => {
  test("keeps its promises on its seeds and on a fixed run of made inputs", async () => {
    const harness = await loadHarness(name);
    loaded.push(harness);
    const limit = harness.limitMs ?? 2000;
    const timed = async (input) => {
      const started = performance.now();
      await harness.check(input);
      const took = performance.now() - started;
      if (took > limit) throw new PropertyFailure(`took ${Math.round(took)} ms, over ${limit}`);
    };
    for (const seed of harness.seeds) await timed(seed);
    await fc.assert(fc.asyncProperty(harness.arbitrary(fc), timed), {
      seed: SEED,
      numRuns: harness.runs,
    });
    expect(harness.seeds.length).toBeGreaterThan(0);
  }, 120_000);
});

test("a finding sealed for the maintainers opens with their private key, and with no other", () => {
  const pair = () =>
    generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
  const maintainers = pair();
  const files = { "crash-1": Buffer.from([0, 255, 1]), "last-run.log": Buffer.from("what broke") };
  const sealed = seal(files, maintainers.publicKey);
  expect(JSON.stringify(sealed)).not.toContain("what broke");
  expect(open(sealed, maintainers.privateKey)).toEqual(files);
  expect(() => open(sealed, pair().privateKey)).toThrow();
});
