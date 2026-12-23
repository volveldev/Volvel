import { Type } from "typebox";
import { badRequest, HttpError } from "../kernel/errors.js";
import type { RequestContext } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { countHit } from "../kernel/ratelimit.js";
import { TRIMMED } from "../kernel/trimmed.js";

export const Id = Type.String({ format: "uuid" });
export const Time = Type.String({ format: "date-time" });
export const NullableId = Type.Union([Id, Type.Null()]);
export const NullableTime = Type.Union([Time, Type.Null()]);
export const NullableString = Type.Union([Type.String(), Type.Null()]);
/**
 * A change of a row that says what it was made from: the values to save, and the value each of
 * those columns had when whoever sends it began (#1189).
 */
export const RowChange = Type.Object({
  values: Type.Record(Type.String({ maxLength: 200 }), Type.Unknown(), {
    minProperties: 1,
    description: "The columns to change, with their new values.",
  }),
  from: Type.Record(Type.String({ maxLength: 200 }), Type.Unknown(), {
    description:
      "The value that each of these columns had when it was read, as the API gave it. A long number " +
      "in a `json` column may have all its digits here, and each digit is then compared.",
  }),
});

/**
 * What a change of a row may send. It holds each value two times, as it was and as it is to be, so
 * it takes twice what the change of a row alone takes (1 MB), and a little for the names.
 */
export const ROW_CHANGE_BYTES = 2 * 1024 * 1024 + 64 * 1024;

/** Which page a widget's route is asked about: an interface's or a dashboard, as published or its draft. */
export const PageAsked = {
  of: Type.Union([Type.Literal("interface"), Type.Literal("dashboard")]),
  path: Type.String({ minLength: 1, maxLength: 255 }),
  page: Type.Optional(Type.String({ maxLength: 40 })),
  draft: Type.Optional(Type.String({ maxLength: 5 })),
};
export const AnyObject = Type.Unsafe<Record<string, unknown>>({
  type: "object",
  additionalProperties: true,
});
export const Slug = Type.String({ pattern: "^[a-z0-9]+(-[a-z0-9]+)*$", maxLength: 63 });
/**
 * What a person calls a thing. The spaces around it are removed before its length is checked
 * (`trimmedKeyword`), as the console does, so a name of only spaces is refused.
 */
export const nameOf = (maxLength: number) =>
  Type.String({ minLength: 1, maxLength, [TRIMMED]: true });
export const Name = nameOf(200);

export const TenantParams = Type.Object({ t: Id });
export const WorkspaceParams = Type.Object({ t: Id, w: Id });
export const NoContent = Type.Null({ description: "Done." });
/** How a model writes its rows: `replace`, `append`, `merge` or `history`. */
export const WriteMode = Type.Union([
  Type.Literal("replace"),
  Type.Literal("append"),
  Type.Literal("merge"),
  Type.Literal("history"),
]);

export const iso = (date: Date) => date.toISOString();
export const isoOrNull = (date: Date | null) => date?.toISOString() ?? null;

export interface PageArgs {
  limit: number;
  /** The key of the last item on the previous page. */
  after: string | undefined;
}

export function pageArgs(query: { limit?: number; cursor?: string }): PageArgs {
  let after: string | undefined;
  if (query.cursor !== undefined) {
    after = Buffer.from(query.cursor, "base64url").toString("utf8");
    if (after === "" || Buffer.from(after, "utf8").toString("base64url") !== query.cursor) {
      throw badRequest("The cursor is not valid.");
    }
  }
  return { limit: query.limit ?? 50, after };
}

/** Turns `limit + 1` fetched rows into a page. */
export function toPage<Row, Item>(
  rows: Row[],
  args: PageArgs,
  key: (row: Row) => string,
  map: (row: Row) => Item,
): { items: Item[]; nextCursor: string | null } {
  const page = rows.slice(0, args.limit);
  const last = page.at(-1);
  return {
    items: page.map(map),
    nextCursor:
      rows.length > args.limit && last
        ? Buffer.from(key(last), "utf8").toString("base64url")
        : null,
  };
}

/**
 * The answer to a change to a tenant's access that waits for a second person:
 * nothing changed yet, and this is the access change someone else has to approve.
 */
export const Waiting = Type.Object(
  {
    waiting: Type.Literal(true),
    release: Type.Object({ id: Id, number: Type.Integer(), status: Type.String() }),
    detail: Type.String(),
  },
  { description: "Nothing changed yet. The tenant asks for a second person to approve it." },
);
export const waiting = (release: { id: string; number: number; status: string }) => ({
  waiting: true as const,
  release: { id: release.id, number: release.number, status: release.status },
  detail:
    "This tenant asks for a second person before its access changes. Nothing changed yet: someone else who may change access has to approve it.",
});

/** What a deploy does to each model's derived table, in its summary and its preview (#407). */
export const ModelReviews = Type.Array(
  Type.Object({
    path: Type.String(),
    from: Type.Optional(Type.String({ description: "The path it had, for one that is renamed." })),
    change: Type.Union(
      [
        Type.Literal("created"),
        Type.Literal("updated"),
        Type.Literal("renamed"),
        Type.Literal("deleted"),
        Type.Literal("inputs"),
      ],
      { description: "`inputs`: the model did not change, but a table it reads did." },
    ),
    writeMode: WriteMode,
    mergeKey: Type.Optional(Type.Array(Type.String())),
    changed: Type.Array(Type.String(), {
      description: 'What changed in the model, in words: "SQL", "write mode", "merge key".',
    }),
    rows: Type.Union([Type.Integer(), Type.Null()], {
      description: "How many rows its derived table holds now. Null when it has no table yet.",
    }),
    fromScratch: Type.Boolean({
      description: "Its next run writes the table again from nothing: a replace model.",
    }),
    why: Type.String({ description: "Why it is rebuilt, or that it carries on, in a sentence." }),
    table: Type.Array(Type.String(), {
      description:
        "What the deploy does to the table's columns and key, one sentence each: added, widened, changed or retired, and a numeric kept as a number.",
    }),
    warnings: Type.Array(Type.String(), {
      description:
        "What to check before deploying: row rules looser than an input's (a model reads every row of what it reads), or rows a new write mode drops.",
    }),
    notes: Type.Array(Type.String(), {
      description:
        "What to check that the review cannot decide, softer than a warning: row rules that differ from an input's in a way their shapes do not say is as strict.",
    }),
    fullRefresh: Type.Optional(
      Type.Boolean({
        description:
          "A full refresh is offered after the deploy: the model reads only new rows, and the rows already there were made by other SQL or read by another column.",
      }),
    ),
    readers: Type.Array(
      Type.Object({ kind: Type.String(), path: Type.String(), how: Type.String() }),
      { description: "What reads its derived table once deployed: models first." },
    ),
  }),
  {
    description:
      "For each model the deploy changes, or whose table changes because a table it reads does: what changed, whether its table is rebuilt or carries on, its columns, and what reads it.",
  },
);

/** Previews of a deploy or a promotion one person may ask for in a minute, all kinds together. */
const PREVIEWS_A_MINUTE = 30;

/**
 * Counts a preview of a deploy or a promotion against the one count its caller has for them
 * all, and refuses with 429 past it. Each preview carries the change out and takes it back,
 * so each holds locks while it runs.
 */
export async function countPreview(kernel: Kernel, ctx: RequestContext): Promise<void> {
  const { principal } = ctx;
  const { hits, ttl } = await countHit(
    kernel.db,
    `preview:${principal.type}:${principal.id ?? ""}`,
    60_000,
  );
  if (hits > PREVIEWS_A_MINUTE) {
    throw new HttpError(
      429,
      "rate_limited",
      `You can preview at most ${PREVIEWS_A_MINUTE} deploys and promotions a minute. Wait, then check again.`,
      undefined,
      { "retry-after": String(Math.max(1, Math.ceil(ttl / 1000))) },
    );
  }
}

/** What a deploy goes ahead with, and says. */
export const DeployWarnings = Type.Array(
  Type.Object({
    path: Type.String(),
    message: Type.String(),
    notSetUp: Type.Optional(
      Type.Literal(true, {
        description:
          "The warning is about something that is not set up in this workspace. A run that reaches it fails until it is.",
      }),
    ),
  }),
);
