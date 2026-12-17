import { badRequest } from "./errors.js";
import { FIGURES } from "./figures.js";
import {
  DERIVED,
  type Every,
  namedFigures,
  READABLE,
  type ReadableFigure,
  readFigures,
} from "./figures-read.js";
import type { Kernel } from "./kernel.js";

/**
 * What the figures API answers (#30), for the routes in `routes/figures.ts`, the instance's MCP
 * server and the assistant's `get_figures` tool alike.
 */

/** The longest span one request reads, and the most periods it gives back. */
const MAX_SPAN_DAYS = 400;
const MAX_PERIODS = 2000;
const PERIOD_MS: Record<Exclude<Every, "all">, number> = {
  "5m": 5 * 60_000,
  hour: 3_600_000,
  day: 86_400_000,
};

/** The names, span and period a request asks for, checked. */
function asked(query: { names: string; from?: string; to?: string; every?: Every }) {
  const names = [
    ...new Set(
      query.names
        .split(",")
        .map((one) => one.trim())
        .filter(Boolean),
    ),
  ];
  const unknown = names.filter((one) => !READABLE.includes(one as ReadableFigure));
  if (names.length === 0 || unknown.length > 0) {
    throw badRequest(
      unknown.length > 0
        ? `There is no figure called ${unknown.map((one) => `"${one}"`).join(", ")}. Figures: ${READABLE.join(", ")}.`
        : "Name at least one figure.",
    );
  }
  const to = query.to ? new Date(query.to) : new Date();
  const from = query.from ? new Date(query.from) : new Date(to.getTime() - 86_400_000);
  if (!(from < to)) throw badRequest("`from` must be before `to`.");
  if (to.getTime() - from.getTime() > MAX_SPAN_DAYS * 86_400_000) {
    throw badRequest(`One request reads at most ${MAX_SPAN_DAYS} days.`);
  }
  const every: Every = query.every ?? "hour";
  if (every !== "all" && (to.getTime() - from.getTime()) / PERIOD_MS[every] > MAX_PERIODS) {
    throw badRequest(
      `That is more than ${MAX_PERIODS} periods: ask for a longer period or a shorter span.`,
    );
  }
  return { names: names as ReadableFigure[], from, to, every };
}

const meaning = (names: readonly ReadableFigure[]) =>
  Object.fromEntries(
    names.map((name) => [
      name,
      (FIGURES as Record<string, string>)[name] ?? (DERIVED as Record<string, string>)[name] ?? "",
    ]),
  );

/**
 * What the figures API answers for one tenant: also what the `get_figures` tool answers.
 * `query` is checked as the route checks it.
 */
export async function figuresFor(
  kernel: Kernel,
  tenantId: string,
  query: { names: string; from?: string; to?: string; every?: Every; by?: "workspace" },
) {
  const ask = asked(query);
  const rows = await readFigures(kernel.db, {
    ...ask,
    tenantId,
    ...(query.by ? { by: query.by } : {}),
  });
  return {
    from: ask.from.toISOString(),
    to: ask.to.toISOString(),
    every: ask.every,
    figures: meaning(ask.names),
    items: await namedFigures(kernel.db, rows),
  };
}

/** What the figures API answers for every tenant together, or a row for each tenant. */
export async function instanceFiguresFor(
  kernel: Kernel,
  query: { names: string; from?: string; to?: string; every?: Every; by?: "tenant" },
) {
  const ask = asked(query);
  const rows = await readFigures(kernel.db, { ...ask, ...(query.by ? { by: query.by } : {}) });
  return {
    from: ask.from.toISOString(),
    to: ask.to.toISOString(),
    every: ask.every,
    figures: meaning(ask.names),
    items: await namedFigures(kernel.db, rows),
  };
}
