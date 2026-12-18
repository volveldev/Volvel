/**
 * What every fuzz harness shares (#447). A harness is a module in `targets/` whose default export
 * is a `Harness`: a parser of what tenants write, the promises it keeps, and the inputs to start
 * from. Two drivers run the same harness:
 *
 *   - `scripts/fuzz/run.mjs` (`pnpm fuzz`): Jazzer.js, coverage-guided, for a fixed time each.
 *     Jazzer hands the harness bytes, and `fromBytes` makes them its input.
 *   - `scripts/fuzz/fuzz.test.mjs`: fast-check, a fixed seed and a fixed number of runs, in the
 *     unit tests. `arbitrary` makes its inputs, so a short run reaches past the first refusal.
 *
 * `check` throws a `PropertyFailure` when a promise is broken. Any other error that escapes it is a
 * failure too: a parser throws only what it declares.
 *
 * @typedef {object} Harness
 * @property {string} name The file's name in `targets/`, and the name `pnpm fuzz` takes.
 * @property {string} what The parser, and the promises its check holds it to.
 * @property {readonly unknown[]} seeds The cases of the parser's own tests, as inputs.
 * @property {(fc: typeof import("fast-check")) => import("fast-check").Arbitrary<unknown>} arbitrary
 * @property {(data: Buffer) => unknown} fromBytes Jazzer's bytes as an input.
 * @property {(input: unknown) => Buffer} toBytes An input as bytes, for the corpus and a report.
 * @property {(input: unknown) => unknown} check Throws when a promise is broken. May be async.
 * @property {boolean} [sync] The check returns no promise: Jazzer runs it with `--sync`.
 * @property {number} runs How many inputs the unit test tries.
 * @property {number} [limitMs] How long one input may take, in the unit test. 2000 when left out.
 * @property {string[]} [instrument] What Jazzer adds coverage to, by path. Our own `dist/` when left out.
 * @property {() => unknown} [close] Lets go of what the harness started, such as a thread.
 */

/** A promise of the parser was broken by an input. */
export class PropertyFailure extends Error {
  constructor(message) {
    super(message);
    this.name = "PropertyFailure";
  }
}

/** Throws a `PropertyFailure` unless `condition` holds. */
export function hold(condition, message) {
  if (!condition) throw new PropertyFailure(typeof message === "function" ? message() : message);
}

const describeError = (error) =>
  error instanceof Error
    ? `${error.name}: ${error.message}\n${error.stack?.split("\n").slice(1, 6).join("\n") ?? ""}`
    : String(error);

/**
 * Runs `call`, and gives back what it returned, or `{ refused: error }` when it threw one of the
 * errors it declares. Any other error is a failure, named for what it was: a `TypeError`, a
 * `RangeError`, a stack overflow.
 *
 * @template T
 * @param {(error: unknown) => boolean} declared
 * @param {() => T} call
 * @returns {T | { refused: unknown }}
 */
export function only(declared, call) {
  let result;
  try {
    result = call();
  } catch (error) {
    if (declared(error)) return { refused: error };
    throw new PropertyFailure(`threw what it does not declare: ${describeError(error)}`);
  }
  if (result instanceof Promise) {
    return result.then(
      (value) => value,
      (error) => {
        if (declared(error)) return { refused: error };
        throw new PropertyFailure(`threw what it does not declare: ${describeError(error)}`);
      },
    );
  }
  return result;
}

/** Whether `only` gave back a refusal. */
export const refused = (result) =>
  typeof result === "object" && result !== null && Object.hasOwn(result, "refused");

/** Never throws: for a parser that declares no error at all. */
export const none = () => false;

/** Text as bytes, and bytes as text. Most parsers read text. */
export const text = {
  fromBytes: (data) => data.toString("utf8"),
  toBytes: (input) => Buffer.from(String(input), "utf8"),
};

/** A value as JSON bytes, and bytes as a value: what does not parse is the text itself. */
export const json = {
  fromBytes: (data) => {
    const source = data.toString("utf8");
    try {
      return JSON.parse(source);
    } catch {
      return source;
    }
  },
  toBytes: (input) => Buffer.from(JSON.stringify(input) ?? "null", "utf8"),
};

/**
 * Text that looks like what the parser reads: one of its seeds, changed in a few places by the
 * words of its language or by any characters; the words alone, in any order; or any text at all.
 * Without the seeds and the words, a short run would stop at the first refusal every time.
 *
 * @param {typeof import("fast-check")} fc
 * @param {{ seeds: readonly string[]; words?: readonly string[]; maxLength?: number }} options
 */
export function textLike(fc, { seeds, words = [], maxLength = 400 }) {
  const word = words.length > 0 ? fc.oneof(fc.constantFrom(...words), fc.string()) : fc.string();
  const piece = fc.oneof(
    { weight: 3, arbitrary: word },
    { weight: 1, arbitrary: fc.string({ unit: "binary", maxLength: 8 }) },
  );
  const edit = fc.record({ at: fc.nat(), cut: fc.nat({ max: 12 }), put: piece });
  const changed =
    seeds.length > 0
      ? fc
          .tuple(fc.constantFrom(...seeds), fc.array(edit, { minLength: 1, maxLength: 4 }))
          .map(([seed, edits]) => {
            let out = seed;
            for (const { at, cut, put } of edits) {
              const place = out.length === 0 ? 0 : at % (out.length + 1);
              out = out.slice(0, place) + put + out.slice(place + cut);
            }
            return out.slice(0, maxLength * 4);
          })
      : fc.string();
  return fc.oneof(
    { weight: 5, arbitrary: changed },
    { weight: 2, arbitrary: fc.array(piece, { maxLength: 30 }).map((parts) => parts.join(" ")) },
    { weight: 1, arbitrary: fc.array(piece, { maxLength: 30 }).map((parts) => parts.join("")) },
    { weight: 1, arbitrary: fc.string({ unit: "grapheme", maxLength }) },
  );
}

/**
 * Any JSON value, with the keys and the values a structure of this parser uses mixed in, so that a
 * run reaches past the check of the outermost shape.
 *
 * @param {typeof import("fast-check")} fc
 * @param {{ keys?: readonly string[]; strings?: readonly string[]; depth?: number }} options
 */
export function jsonLike(fc, { keys = [], strings = [], depth = 5 }) {
  const key = keys.length > 0 ? fc.oneof(fc.constantFrom(...keys), fc.string()) : fc.string();
  const string =
    strings.length > 0 ? fc.oneof(fc.constantFrom(...strings), fc.string()) : fc.string();
  const { value } = fc.letrec((tie) => ({
    value: fc.oneof(
      { depthSize: "small", maxDepth: depth },
      string,
      fc.integer(),
      fc.double(),
      fc.boolean(),
      fc.constant(null),
      fc.array(tie("value"), { maxLength: 5 }),
      fc.dictionary(key, tie("value"), { maxKeys: 6 }),
    ),
  }));
  return value;
}
