import { sql } from "@volvel/db";
import { type Field, FUZZY_MIN_LENGTH, rank, wordsOf } from "@volvel/markup/fuzzy";
import { type TSchema, Type } from "typebox";

/** What a reference says a list's `search` does (#733). */
export function searchWords(what: string): string {
  return (
    `Finds ${what} as typed or spelled nearly so, such as "invoce" for "invoice". ` +
    "Every word must match. The best matches come first, and `nextCursor` pages through them."
  );
}

/** Query parameters every list route accepts. */
export const PageQuery = Type.Object({
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 50 })),
  cursor: Type.Optional(Type.String({ description: "Opaque. Pass back nextCursor unchanged." })),
});

/** `PageQuery` and a `search` that a list route matches against its names. */
export const SearchPageQuery = Type.Object({
  ...PageQuery.properties,
  search: Type.Optional(
    Type.String({ maxLength: 200, description: searchWords("the name or email") }),
  ),
});

/** The response shape of every list route. */
export function pageOf<T extends TSchema>(item: T) {
  return Type.Object({
    items: Type.Array(item),
    nextCursor: Type.Union([Type.String(), Type.Null()]),
  });
}

/**
 * The response of a list route that has no cursor: it answers every item it has, or at most `cap`
 * of them. Its description is what a reference prints, so a reader can tell a list that is whole
 * from one that is cut short. A list that can be longer than a page takes `PageQuery` and
 * `pageOf` instead.
 */
export function listOf<T extends TSchema>(item: T, cap?: number) {
  return Type.Object(
    { items: Type.Array(item) },
    {
      description:
        cap === undefined
          ? "Every one there is. The list has no cursor."
          : `At most ${cap}. The list has no cursor, so what is past ${cap} is not reachable through this route.`,
    },
  );
}

/**
 * For a list that has always answered every item it has: `search` narrows it by name, and a
 * `limit` pages it, in the order of the name. Asked for no `limit`, it answers all of them.
 */
export const NamedListQuery = Type.Object({
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
  cursor: Type.Optional(Type.String({ description: "Opaque. Pass back nextCursor unchanged." })),
  search: Type.Optional(Type.String({ maxLength: 200, description: searchWords("the name") })),
});

/** The cursor key of a row of a list in the order of the name, and the two parts of one. */
export const nameKey = (row: { name: string; id: string }) => `${row.name}\u0000${row.id}`;
export const afterName = (after: string | undefined) => {
  if (after === undefined) return undefined;
  const at = after.lastIndexOf("\u0000");
  return at < 0 ? undefined : { name: after.slice(0, at), id: after.slice(at + 1) };
};

/**
 * The most rows a search takes from the database to rank. The database makes a loose first cut
 * ({@link nearSearch}); the rows are then ranked in Node with the console's own matching
 * (`@volvel/markup/fuzzy`), and pages are taken from that order.
 */
export const SEARCH_CANDIDATES = 500;

/** The pairs of letters of a word, each once: what a near spelling still shares with it. */
function pairsOf(word: string): string[] {
  const pairs = new Set<string>();
  for (let at = 0; at + 2 <= word.length; at++) pairs.add(word.slice(at, at + 2));
  return [...pairs];
}

export const escapeLike = (text: string) => text.replace(/[%_\\]/g, "\\$&");

/**
 * The database's loose first cut for a search: a row where a column holds any pair of letters of a
 * word, or a short word whole. Jaro-Winkler is not in Postgres, so this finds the candidates, a
 * typo's included ("invoce" shares `in`, `nv`, `vo` with "invoice"), and `closeness` (how many of
 * the pairs a row holds) puts the likeliest first, to take {@link SEARCH_CANDIDATES} of them. Each
 * column is matched in lower case, so it is a column or an expression of the select.
 */
export function nearSearch(search: string, columns: readonly string[]) {
  const patterns = new Set<string>();
  for (const word of wordsOf(search)) {
    if (word.length < FUZZY_MIN_LENGTH) patterns.add(`%${escapeLike(word)}%`);
    else for (const pair of pairsOf(word)) patterns.add(`%${escapeLike(pair)}%`);
  }
  // Each word as typed, accents kept, in case the folded pairs miss a column that has them.
  for (const word of search.toLowerCase().split(/\s+/).filter(Boolean)) {
    patterns.add(`%${escapeLike(word)}%`);
  }
  const tests = columns.flatMap((column) =>
    [...patterns].map((pattern) => sql<boolean>`lower(${sql.ref(column)}) like ${pattern}`),
  );
  return {
    where: sql<boolean>`(${sql.join(tests, sql` or `)})`,
    closeness: sql<number>`(${sql.join(
      tests.map((test) => sql`(case when ${test} then 1 else 0 end)`),
      sql` + `,
    )})`,
  };
}

/** A page's cursor while searching: how many of the ranked rows came before it. */
const SEARCH_CURSOR = /^~(\d+)$/;

/**
 * One page of a search: the candidates ranked with the console's matching, best first, and the
 * page the cursor asks for. Give `rows` and `key` to `toPage`, as for rows fetched with
 * `limit + 1`: `rows` holds one more than the page when there are more.
 */
export function searchPage<Row>(
  candidates: readonly Row[],
  search: string,
  fields: readonly Field<Row>[],
  args: { limit: number; after: string | undefined },
): { rows: Row[]; key: () => string } {
  const from = args.after === undefined ? 0 : Number(SEARCH_CURSOR.exec(args.after)?.[1] ?? 0);
  const ranked = rank(search, candidates, fields);
  return {
    rows: ranked.slice(from, from + args.limit + 1),
    key: () => `~${from + args.limit}`,
  };
}
