import type { IncomingMessage } from "node:http";
import {
  exactJson,
  type RoundedNumber,
  type RoundedValue,
  roundedHeader,
  roundedNumbers,
  roundedOf,
} from "@volvel/widgets/internal/json";
import type { FastifyInstance, FastifyReply } from "fastify";
import { Type } from "typebox";
import { badRequest } from "../errors.js";
import type { Row, RowTarget } from "./rows.js";

/**
 * A `json` value has numbers of any length, and a double does not (#1160). What is answered stays
 * the parsed value. Beside it, what reading it changed is kept by the value itself (`readJsonValue`), so that
 * whoever answers can say it (`roundedIn`), and an export can write the true text (`exactText`).
 */

/** By a row and a column: a JSON value that is a rounded number itself, which `roundedOf` cannot know. */
const bare = new WeakMap<Row, Map<string, readonly RoundedNumber[]>>();

/** Makes a row's `json` value that is a rounded number (`readJsonValue`) a plain number, and keeps that it was. */
export function keepBare(row: Row, column: string): void {
  const value = row[column];
  if (!(value instanceof Number)) return;
  bare.set(row, (bare.get(row) ?? new Map()).set(column, roundedOf(value)));
  row[column] = value.valueOf();
}

const roundedAt = (row: Row, column: string): readonly RoundedNumber[] =>
  bare.get(row)?.get(column) ?? roundedOf(row[column]);

/** How many numbers of one value an answer names. */
const NAMED = 100;

/** What an answer with these rows says of the numbers in them that were rounded: nothing when none was. */
export function roundedIn(rows: readonly Row[]): { rounded?: RoundedValue[] } {
  const rounded: RoundedValue[] = [];
  rows.forEach((row, at) => {
    for (const column of Object.keys(row)) {
      const numbers = roundedAt(row, column);
      if (numbers.length === 0) continue;
      rounded.push({
        row: at,
        column,
        numbers: numbers.slice(0, NAMED),
        ...(numbers.length > NAMED ? { more: true } : {}),
      });
    }
  });
  return rounded.length > 0 ? { rounded } : {};
}

/** Says the same of an answer that is one row, in the header `volvel-rounded`. */
export function sayRounded(reply: FastifyReply, row: Row): void {
  const { rounded } = roundedIn([row]);
  if (rounded) reply.header("volvel-rounded", roundedHeader(rounded));
}

/** A row's value with the numbers the database has: the JSON text where one was rounded, else the value. */
export function exactText(row: Row, column: string): unknown {
  const numbers = roundedAt(row, column);
  if (numbers.length === 0) return row[column];
  return new ExactJson(exactJson(row[column], undefined, numbers));
}

/** JSON text that is written as it is. */
export class ExactJson {
  constructor(readonly text: string) {}
}

export const RoundedValues = Type.Array(
  Type.Object({
    row: Type.Integer({ description: "The row's place among the rows sent, from 0." }),
    column: Type.String(),
    numbers: Type.Array(
      Type.Object({
        path: Type.String({
          description: "Where in the value the number is, as a JSON Pointer: `/owner/id`.",
        }),
        number: Type.String({ description: "The number as the database has it." }),
      }),
    ),
    more: Type.Optional(
      Type.Boolean({
        description: `The value has more such numbers than the ${NAMED} that are named.`,
      }),
    ),
  }),
  {
    description:
      "The numbers in `json` values that are rounded in this answer, because they have more " +
      "digits than a double holds. To write such a value back changes them. Left out when there are none.",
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

/** The numbers of a request's JSON body that reading it changed. */
const roundedInBody = (request: IncomingMessage) => roundedNumbers(bodies.get(request) ?? "");

const refuse = (found: readonly RoundedNumber[]) => {
  if (found.length === 0) return;
  throw badRequest(
    "The request has a number with more digits than Volvel can keep in JSON.",
    found.slice(0, NAMED).map(({ path, number }) => ({
      path,
      message: `${number} has too many digits for a JSON number. Send it as text: "${number}"`,
    })),
  );
};

/** Refuses a body of rows with a number in a `json` column that would be stored as another one. */
export function refuseRounded(request: IncomingMessage, target: RowTarget, batch: boolean): void {
  const json = new Set(
    target.columns.filter((column) => column.type === "json").map((column) => column.name),
  );
  refuse(
    roundedInBody(request).filter(({ path }) => {
      const name = path.split("/")[batch ? 3 : 1];
      return name !== undefined && json.has(name.replaceAll("~1", "/").replaceAll("~0", "~"));
    }),
  );
}

/** Refuses an action's inputs with such a number inside a JSON value. */
export function refuseRoundedInputs(request: IncomingMessage): void {
  refuse(roundedInBody(request).filter(({ path }) => /^\/inputs\/[^/]+\//.test(path)));
}
