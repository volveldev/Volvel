import type { IncomingMessage } from "node:http";
import {
  exactJson,
  type Found,
  findRounded,
  foundIn,
  isChanged,
  newWork,
  numberProblem,
  type Place,
  type RoundedValue,
  roundedHeader,
  type Work,
  withNumbersAsText,
} from "@volvel/widgets/internal/json";
import type { FastifyInstance, FastifyReply } from "fastify";
import { Type } from "typebox";
import { badRequest } from "../errors.js";
import type { OnNumbers } from "./keep-numbers.js";
import type { Row, RowTarget } from "./rows.js";

/**
 * A `json` value has numbers of any length, and a double does not (#1160). What is answered stays
 * the parsed value. The text it came from is kept beside it (`readJsonValue`), so that whoever
 * answers can say which numbers were changed (`roundedIn`), and what is written has the true ones
 * (`exactText`).
 */

/** By a row and a column: a JSON value that is a rounded number itself, as the object that stands for it. */
const bare = new WeakMap<Row, Map<string, unknown>>();

/** Makes a row's `json` value that is a rounded number (`readJsonValue`) a plain number, and keeps that it was. */
export function keepBare(row: Row, column: string): void {
  const value = row[column];
  if (!(value instanceof Number)) return;
  bare.set(row, (bare.get(row) ?? new Map()).set(column, value));
  row[column] = value.valueOf();
}

/** A row's value, or the object that stands for it: what `exactJson` and `foundIn` know. */
const heldAt = (row: Row, column: string): unknown => bare.get(row)?.get(column) ?? row[column];

/** What `roundedIn` says of the values of one answer, each with the row and the column it is in. */
function named(
  values: Iterable<[row: number, column: string, value: unknown]>,
  work: Work = newWork(),
): { roundedNumbers?: RoundedValue[] } {
  const out: RoundedValue[] = [];
  for (const [row, column, value] of values) {
    const { numbers, more } = foundIn(value, work);
    if (numbers.length > 0 || more) out.push({ row, column, numbers, ...(more ? { more } : {}) });
  }
  return out.length > 0 ? { roundedNumbers: out } : {};
}

/**
 * What an answer with these rows says of the numbers in them that were rounded: nothing when none
 * was. `work` is what is left for an answer that has other rows too.
 */
export function roundedIn(rows: readonly Row[], work?: Work): { roundedNumbers?: RoundedValue[] } {
  return named(
    (function* () {
      for (const [at, row] of rows.entries()) {
        for (const column of Object.keys(row)) yield [at, column, heldAt(row, column)];
      }
    })(),
    work,
  );
}

/** The same for a query's result, whose rows are lists in the order of its columns. */
export function roundedInResult(result: {
  columns: readonly { name: string }[];
  rows: readonly (readonly unknown[])[];
}): { roundedNumbers?: RoundedValue[] } {
  const names = result.columns.map(({ name }) => name);
  const found = named(
    (function* () {
      for (const [at, row] of result.rows.entries()) {
        for (const [index, value] of row.entries()) yield [at, names[index] ?? "", value];
      }
    })(),
  );
  // Two columns can have one name. Whose a number is cannot be said then, so none is named.
  const twice = new Set(names.filter((name, index) => names.indexOf(name) !== index));
  if (twice.size === 0 || !found.roundedNumbers) return found;
  return {
    roundedNumbers: found.roundedNumbers.map((one) =>
      twice.has(one.column) ? { ...one, numbers: [], more: true } : one,
    ),
  };
}

/** Says the same of an answer that is one row, in the header `volvel-rounded`. */
export function sayRounded(reply: FastifyReply, row: Row): void {
  let header = "";
  try {
    const { roundedNumbers } = roundedIn([row]);
    if (roundedNumbers) header = roundedHeader(roundedNumbers);
  } catch {
    // The row may be saved already, so its answer does not fail for this: it says "there are some".
    header = "...";
  }
  if (header) reply.header("volvel-rounded", header);
}

/**
 * Notes the stored numbers that a change to a row put back in place of what they round to, and says
 * them in the header `volvel-kept`, written as `volvel-rounded` is.
 */
export function keptNumbers(): { onNumbers: OnNumbers; say(reply: FastifyReply): void } {
  const all: RoundedValue[] = [];
  return {
    onNumbers: (column, { kept }) => {
      if (kept.length > 0) all.push({ row: 0, column, numbers: kept });
    },
    say: (reply) => {
      if (all.length > 0) reply.header("volvel-kept", roundedHeader(all));
    },
  };
}

/** A row's value with the numbers the database has: the JSON text where one was rounded, else the value. */
export function exactText(row: Row, column: string): unknown {
  const value = heldAt(row, column);
  return isChanged(value) ? new ExactJson(exactJson(value)) : row[column];
}

/**
 * The columns of the rows that `wants` says yes to, with each rounded number as its exact text, for
 * a reader that takes a value as it is. A value with more of them than can be named is left out, and
 * `leftOut` says so.
 */
export function longAsText(
  rows: readonly Row[],
  wants: (column: string) => boolean,
): { rows: Row[]; leftOut?: string } {
  const work = newWork();
  const leftOut = new Set<string>();
  const given = rows.map((row) =>
    Object.fromEntries(
      Object.keys(row).flatMap((column) => {
        if (!wants(column)) return [];
        const value = heldAt(row, column);
        if (!isChanged(value)) return [[column, row[column]]];
        const exact = withNumbersAsText(value, work);
        if (!exact) leftOut.add(column);
        return exact ? [[column, exact.value]] : [];
      }),
    ),
  );
  if (leftOut.size === 0) return { rows: given };
  return {
    rows: given,
    leftOut: `Some values of ${[...leftOut].map((name) => `\`${name}\``).join(", ")} are left out: they have too many long numbers to give exactly. A row without the column has such a value.`,
  };
}

/** JSON text that is written as it is. */
export class ExactJson {
  constructor(readonly text: string) {}
}

export const RoundedValues = Type.Array(
  Type.Object({
    row: Type.Integer({ description: "The row's place in the rows of this answer, from 0." }),
    column: Type.String(),
    numbers: Type.Array(
      Type.Object({
        path: Type.String({
          description: "Where in the value the number is, as a JSON Pointer: `/owner/id`.",
        }),
        number: Type.String({ description: "The exact number, as text." }),
      }),
    ),
    more: Type.Optional(
      Type.Boolean({
        description:
          "The value has other such numbers, which are not named. `numbers` can then be empty.",
      }),
    ),
  }),
  {
    description:
      "Numbers in `json` columns that this answer could not give exactly, because they have more " +
      "digits than a double holds. Do not save such a value back: that stores the rounded number. " +
      "Left out when there are none.",
  },
);

// ----- What is written -----

const bodies = new WeakMap<IncomingMessage, string>();

/** Keeps the text of each JSON body that the routes of `app` are sent, for `refuseRounded` to read. */
export function keepBodies(app: FastifyInstance): void {
  const parse = app.getDefaultJsonParser("error", "error");
  app.addContentTypeParser<string>(
    "application/json",
    { parseAs: "string" },
    (request, body, done) => {
      bodies.set(request.raw, body);
      parse(request, body, done);
    },
  );
}

const refuse = ({ numbers, more, at }: Found) => {
  if (numbers.length === 0 && !more) return;
  throw badRequest("The request has a number that Volvel cannot keep in JSON as it is.", [
    ...numbers.map(({ path, number }) => ({ path, message: numberProblem(number) })),
    ...(more
      ? [
          {
            path: at || "/",
            message:
              "There are more such numbers here. Send each one as text, in quotes, or with at most 15 digits.",
          },
        ]
      : []),
  ]);
};

/** How many numbers one refusal names. */
const NAMED = 100;

/**
 * The numbers of a request's body that reading it changes, in the places `wanted` says yes to.
 */
const roundedInBody = (request: IncomingMessage, wanted: (place: Place) => boolean): Found =>
  findRounded(bodies.get(request) ?? "", { most: NAMED, wanted });

/** Where a body has a row's columns: it is the row, it is `{ rows }`, or it is `{ values, from }`. */
const COLUMNS_AT = { row: 0, rows: 2, values: 1 } as const;

/** Refuses a body of rows with a number in a `json` column that would be stored as another one. */
export function refuseRounded(
  request: IncomingMessage,
  target: RowTarget,
  has: keyof typeof COLUMNS_AT,
): void {
  const json = new Set(
    target.columns.filter((column) => column.type === "json").map((column) => column.name),
  );
  if (json.size === 0) return;
  const at = COLUMNS_AT[has];
  refuse(
    roundedInBody(
      request,
      (place) =>
        place.depth > at && json.has(place.key(at)) && (has !== "values" || place.key(0) === has),
    ),
  );
}

/** The long numbers of a value as one text, whatever the order of its keys is. */
const longOnes = ({ numbers }: Found) =>
  numbers
    .map(({ path, number }) => `${path}=${number}`)
    .sort()
    .join("\n");

/**
 * Whether the long numbers in a row's value are others than those that the request's `from` has for
 * the column. `from` can also have the value as the API gave it, with its numbers rounded: then,
 * and when a value has more of them than can be named, only the doubles can be compared.
 */
export function longNumbersDiffer(request: IncomingMessage, row: Row, column: string): boolean {
  const sent = findRounded(bodies.get(request) ?? "", {
    wanted: (place) => place.key(0) === "from" && place.key(1) === column,
  });
  const now = foundIn(heldAt(row, column));
  if (sent.numbers.length === 0 || sent.more || now.more) return false;
  const start = `/from/${column.replaceAll("~", "~0").replaceAll("/", "~1")}`;
  const numbers = sent.numbers.map((one) => ({ ...one, path: one.path.slice(start.length) }));
  return longOnes({ numbers }) !== longOnes(now);
}

/** Whether a row's value has a number that its parsed value does not. */
export const hasLongNumbers = (row: Row, column: string): boolean => isChanged(heldAt(row, column));

/**
 * Refuses an action's inputs with such a number inside a JSON value. A number that is the whole of
 * an input is refused only where it is for a `json` column, `columns`: a number field takes it.
 */
export function refuseRoundedInputs(request: IncomingMessage, columns: ReadonlySet<string>): void {
  refuse(
    roundedInBody(
      request,
      (place) =>
        place.depth > 1 &&
        place.key(0) === "inputs" &&
        (place.depth > 2 || columns.has(place.key(1))),
    ),
  );
}
