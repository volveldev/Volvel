import { SURFACE } from "@volvel/ui";
import { choiceWords, countText, type SummaryData } from "@volvel/widgets";
import { axisFormat, labelOf, numberOf, type ValueFormat } from "./format.ts";

export interface ChartConfig {
  mark?: "line" | "bar" | "area" | "pie" | "scatter" | "heatmap";
  format?: ValueFormat;
  legend?: "auto" | "hidden";
  horizontal?: boolean;
  bars?: "stacked" | "grouped";
  /** Draws the period before. Stored with `compareTo`, which the server reads (see `withCompare`). */
  compare?: boolean;
  compareTo?: string;
  /** A line or an area is drawn smooth. */
  smooth?: boolean;
  /** A line marks each point, and so does an area when this is true. Left out: a line does. */
  points?: boolean;
  /** Values written on the bars. */
  values?: boolean;
  /** The axes are titled. Left out: they are not (the boards draw none until it is asked for). */
  axisTitles?: boolean;
  /** `theme`, or a named palette. Left out: the theme's. */
  colors?: "theme" | "cool" | "warm" | "mono";
  /** The order of what is along the bottom, when it is not a date. Left out: as it came. */
  order?: "biggest" | "smallest" | "label";
  /** Periods with nothing in them are drawn as zero. */
  fillGaps?: boolean;
  /** The column along the bottom. Left out: the first breakdown. */
  x?: string;
  /** The column up the side. Left out: the first value. */
  y?: string;
  /** The words of the title along the bottom, when axes are titled. Left out: the column's name. */
  xTitle?: string;
  /** The words of the title up the side, when axes are titled. Left out: the value's name. */
  yTitle?: string;
}

/** The column that carries the period before, point for point, on a compared chart. */
export const BEFORE = "period_before";

const TEMPORAL = new Set(["date", "timestamp"]);

/**
 * The named palettes, as colors both themes can carry. `theme` takes the tokens, which a spec cannot hold.
 * In each, neighbours differ in hue, not only in lightness.
 */
export const PALETTES: Record<"cool" | "warm" | "mono", string[]> = {
  cool: ["#38bdf8", "#a78bfa", "#2dd4bf", "#818cf8", "#34d399", "#60a5fa"],
  warm: ["#f59e0b", "#ef4444", "#eab308", "#ec4899", "#f97316", "#a16207"],
  mono: ["#64748b", "#94a3b8", "#475569", "#cbd5e1", "#334155", "#7c8ba1"],
};

/** The heatmap's colors run from low to high: one ramp for each named palette. */
export const RAMPS: Record<"cool" | "warm" | "mono", [string, string]> = {
  cool: ["#e0f2fe", "#0369a1"],
  warm: ["#fef3c7", "#b91c1c"],
  mono: ["#e2e8f0", "#334155"],
};

/**
 * The comparison a switch stands for. `compare` is what a person sets; the server reads
 * `compareTo`, the page's date filter, so both are kept together. Switching on with no
 * date filter to use leaves it off.
 */
export function withCompare<T extends { compare?: boolean; compareTo?: string }>(
  config: T,
  on: boolean,
  dateFilters: readonly string[],
): T {
  const { compare: _compare, compareTo: _compareTo, ...rest } = config;
  const filter = dateFilters[0];
  return (on && filter !== undefined ? { ...rest, compare: true, compareTo: filter } : rest) as T;
}

/** Whether a configuration compares, as an older page (`compareTo` alone) or a newer one says it. */
export const isComparing = (config: { compare?: boolean; compareTo?: string }): boolean =>
  config.compare !== false && config.compareTo !== undefined;

export type ChartKind = NonNullable<ChartConfig["mark"]> | "bar-sideways";
export type ChartNeed = "a date" | "a split" | "no date" | "a number" | "a group";

/** What a chart is drawn from, as far as its type goes: the columns, and which of them are the breakdowns. */
export interface ChartShape {
  columns: readonly { name: string; type?: string | undefined }[];
  breakdowns: readonly string[];
}

const typeIn = (shape: ChartShape, name: string | undefined) =>
  name === undefined ? undefined : shape.columns.find((column) => column.name === name)?.type;
const NUMERIC = new Set(["number", "integer", "decimal"]);

/**
 * Whether a chart type can work with the data, and what it would need if not. The
 * drawer grays what does not fit and says what it needs.
 */
export function chartFits(
  kind: ChartKind,
  shape: ChartShape,
): { fits: boolean; needs?: ChartNeed } {
  const first = shape.breakdowns[0];
  const when = typeIn(shape, first);
  const dated = when !== undefined && TEMPORAL.has(when);
  const no = (needs: ChartNeed) => ({ fits: false, needs });
  switch (kind) {
    case "line":
    case "area":
      return dated ? { fits: true } : no("a date");
    case "heatmap":
      return shape.breakdowns.length >= 2 ? { fits: true } : no("a split");
    case "pie":
      if (first === undefined) return no("a group");
      return dated ? no("no date") : { fits: true };
    case "scatter":
      return dated || (when !== undefined && NUMERIC.has(when)) ? { fits: true } : no("a number");
    default:
      return first === undefined ? no("a group") : { fits: true };
  }
}

/** The chart type the answers suggest: along a date, a line; otherwise bars (of one, or colored by a split). */
export function suggestedMark(shape: ChartShape): NonNullable<ChartConfig["mark"]> {
  const when = typeIn(shape, shape.breakdowns[0]);
  return when !== undefined && TEMPORAL.has(when) ? "line" : "bar";
}

const DAY = 86_400_000;

/** A point marked on a line: a ring in the line's color, filled with what the chart is on. */
const RING = { filled: false, fill: SURFACE, strokeWidth: 2 } as const;

/**
 * How the values up the side are written once they are big: short, as the boards draw them
 * ("$40k", not "$40,000"). A percentage, and a figure under a thousand, are written as they are.
 */
export function shortAxisFormat(format: string | undefined, biggest: number): string | undefined {
  if (format?.endsWith("%")) return format;
  if (biggest < 1000) return format;
  return (format?.startsWith("$") ? "$" : "") + ".3~s";
}

/** The period a query cut a date into: what a chart steps by to find what it skipped. */
export type Period = "day" | "week" | "month" | "quarter" | "year";

const MONTHS: Record<Period, number> = { day: 0, week: 0, month: 1, quarter: 3, year: 12 };

/**
 * How the dates of a chart are read: as the clock says it, in milliseconds as if that clock were
 * UTC, so that a day is always 24 hours. A day alone, or times that are all midnight in UTC, is read
 * in UTC. Other times are read on the reader's clock, where a day the clocks change on is shorter.
 */
interface Clock {
  read: (value: unknown) => number;
  write: (stamp: number) => string;
}

const parsed = (value: unknown) =>
  value === null || value === undefined ? Number.NaN : Date.parse(String(value));

function clockOf(values: readonly unknown[]): Clock {
  const dated = values.filter((value) => !Number.isNaN(parsed(value)));
  const dateOnly = dated.every((value) => String(value).length === 10);
  if (dateOnly || dated.every((value) => parsed(value) % DAY === 0)) {
    return {
      read: parsed,
      write: (stamp) => {
        const iso = new Date(stamp).toISOString();
        return dateOnly ? iso.slice(0, 10) : iso;
      },
    };
  }
  // The offset is that of the moment itself, so a time is moved by the clock its own day has.
  const offset = (stamp: number) => new Date(stamp).getTimezoneOffset() * 60_000;
  return {
    read: (value) => parsed(value) - offset(parsed(value)),
    write: (stamp) => {
      const at = new Date(stamp);
      return new Date(
        at.getUTCFullYear(),
        at.getUTCMonth(),
        at.getUTCDate(),
        at.getUTCHours(),
        at.getUTCMinutes(),
        at.getUTCSeconds(),
        at.getUTCMilliseconds(),
      ).toISOString();
    },
  };
}

/** The place of the period a day is in, counted so that the next period is one more (weeks begin on Monday). */
function placeOf(stamp: number, period: Period): number {
  const day = Math.floor(stamp / DAY);
  if (period === "day") return day;
  if (period === "week") return Math.floor((day + 3) / 7);
  const at = new Date(stamp);
  return Math.floor((at.getUTCFullYear() * 12 + at.getUTCMonth()) / MONTHS[period]);
}

/** The first day of the period at a place. */
function startOf(place: number, period: Period): number {
  if (period === "day") return place * DAY;
  if (period === "week") return (place * 7 - 3) * DAY;
  return Date.UTC(1970, place * MONTHS[period] - 1970 * 12, 1);
}

/** The date of the period at a place, as far into it as `like` is into its own (weeks that begin on a Sunday). */
function dateAt(place: number, period: Period, like: number): number {
  const stamp = startOf(place, period) + like - startOf(placeOf(like, period), period);
  return placeOf(stamp, period) === place ? stamp : startOf(place, period);
}

/** The rows in the order of their dates, those with no date last. */
function byDate(rows: Record<string, unknown>[], x: string, clock: Clock) {
  const at = (row: Record<string, unknown>) => {
    const stamp = clock.read(row[x]);
    return Number.isNaN(stamp) ? Number.MAX_VALUE : stamp;
  };
  return rows.sort((a, b) => at(a) - at(b));
}

/**
 * The period dates seem to be cut into, from the smallest step between them, for a query that does
 * not say. None when they are a step apart that no period has.
 */
function guessedPeriod(stamps: readonly number[]): Period | undefined {
  const distinct = [...new Set(stamps)].sort((a, b) => a - b);
  const smallest = distinct
    .slice(1)
    .reduce((least, stamp, at) => Math.min(least, stamp - (distinct[at] as number)), Infinity);
  if (smallest <= DAY) return "day";
  if (smallest === 7 * DAY) return "week";
  if (smallest >= 27 * DAY && smallest <= 32 * DAY) return "month";
  return smallest >= 88 * DAY && smallest <= 93 * DAY ? "quarter" : undefined;
}

/** A Vega expression naming each folded value by its label. */
export function seriesLabels(names: readonly string[], label: (name: string) => string): string {
  const quote = (text: string) => `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  return names.reduceRight(
    (rest, name) => `datum.series === ${quote(name)} ? ${quote(label(name))} : ${rest}`,
    "datum.series",
  );
}

/**
 * Periods the data skips, put back as zero, for each series alike. The step is the period the
 * query cut the dates into, when it is known (`period`), and then the first and last day the page
 * asks for (`span`) are the ends; without them it is guessed from the smallest step between the
 * dates, which is wrong for data that skips every other period. Rows with no date are kept, last.
 */
export function fillGapsIn(
  rows: Record<string, unknown>[],
  x: string,
  measured: readonly string[],
  series?: string,
  how: { period?: Period | undefined; span?: { from: string; to: string } | undefined } = {},
): Record<string, unknown>[] {
  const clock = clockOf(rows.map((row) => row[x]));
  const stamps = rows.map((row) => clock.read(row[x])).filter((stamp) => !Number.isNaN(stamp));
  const like = stamps[0];
  const period = how.period ?? guessedPeriod(stamps);
  if (like === undefined || period === undefined) return rows;
  const place = (stamp: number) => placeOf(stamp, period);
  const places = stamps.map(place);
  const from = how.period && how.span ? Date.parse(how.span.from) : Number.NaN;
  const to = how.span ? Date.parse(how.span.to) : Number.NaN;
  const first = places.reduce(
    (a, b) => Math.min(a, b),
    Number.isNaN(from) ? Infinity : place(from),
  );
  const last = places.reduce((a, b) => Math.max(a, b), Number.isNaN(to) ? -Infinity : place(to));
  const keys = series === undefined ? [undefined] : [...new Set(rows.map((row) => row[series]))];
  const nameOf = (key: unknown, at: number) => `${key === undefined ? "" : String(key)}|${at}`;
  const have = new Set(
    rows.map((row) =>
      nameOf(series === undefined ? undefined : row[series], place(clock.read(row[x]))),
    ),
  );
  const out = [...rows];
  for (const key of keys) {
    for (let at = first; at <= last; at++) {
      if (have.has(nameOf(key, at))) continue;
      const row: Record<string, unknown> = { [x]: clock.write(dateAt(at, period, like)) };
      if (series !== undefined) row[series] = key;
      for (const name of measured) row[name] = 0;
      row[BEFORE] = null;
      out.push(row);
    }
  }
  return byDate(out, x, clock);
}

/** How many periods the one before is earlier: that of most of its days, as months are not all as long. */
function periodsBetween(before: { from: number; days: number }, period: Period): number {
  const votes = new Map<number, number>();
  // A long range is looked at every few days: enough to know which months stand against which.
  const step = Math.max(1, Math.ceil(before.days / 2000));
  for (let day = 0; day < before.days; day += step) {
    const stamp = before.from + day * DAY;
    const apart = placeOf(stamp + before.days * DAY, period) - placeOf(stamp, period);
    votes.set(apart, (votes.get(apart) ?? 0) + 1);
  }
  return [...votes].reduce((most, one) => (one[1] > most[1] ? one : most), [0, 0])[0];
}

/**
 * The period before, set against the rows (under `BEFORE`): each date by its distance from the
 * start of its own period, and each series and category by its value. Never by place: a day with
 * no rows is in neither list. An earlier figure that has no row now gets one of its own.
 */
function withBefore(
  rows: Record<string, unknown>[],
  previous: readonly Record<string, unknown>[],
  how: {
    x: string;
    /** The other breakdowns: a row stands against one with the same values in them. */
    others: readonly string[];
    measured: readonly string[];
    /** The earlier figure of a row, as it is drawn. */
    figure: (row: Record<string, unknown>) => number | undefined;
    temporal: boolean;
    /** The days the rows are of, which the period before is as long as. */
    range: { from: string; to: string } | undefined;
    period: Period | undefined;
    /** Periods with nothing are drawn as zero, in both. */
    fill: boolean;
    span: { from: string; to: string } | undefined;
    series: string | undefined;
  },
): Record<string, unknown>[] {
  const { x, others, measured, temporal, range } = how;
  const all = [...rows, ...previous];
  const clock = clockOf(all.map((row) => row[x]));
  const stamps = all.map((row) => clock.read(row[x])).filter((stamp) => !Number.isNaN(stamp));
  const period = how.period ?? guessedPeriod(stamps) ?? "day";
  // Hours, or minutes, of a query: each stands against the same time, days earlier.
  const times = [...new Set(stamps)].sort((a, b) => a - b);
  const within = !how.period && times.some((at, i) => i > 0 && at - (times[i - 1] as number) < DAY);
  const place = (stamp: number) => (within ? stamp : placeOf(stamp, period));
  const days = range ? (Date.parse(range.to) - Date.parse(range.from)) / DAY + 1 : 0;
  const start = range ? Date.parse(range.from) - days * DAY : 0;
  const apart = within ? days * DAY : periodsBetween({ from: start, days }, period);

  const keyOf = (row: Record<string, unknown>, moved: number) => {
    const stamp = temporal ? clock.read(row[x]) : Number.NaN;
    const along = Number.isNaN(stamp) ? String(row[x]) : place(stamp) + moved;
    return JSON.stringify([along, ...others.map((name) => String(row[name]))]);
  };
  const earlier = new Map<string, Record<string, unknown>[]>();
  // With no days to measure from, a date stands against nothing: a guess would be a wrong figure.
  for (const row of temporal && !range ? [] : previous) {
    const key = keyOf(row, apart);
    earlier.set(key, [...(earlier.get(key) ?? []), row]);
  }
  const taken = (key: string) => {
    const row = earlier.get(key)?.shift();
    return row ? (how.figure(row) ?? null) : null;
  };
  let out = rows.map((row) => ({ ...row, [BEFORE]: taken(keyOf(row, 0)) }) as typeof row);

  const drawn = new Set(rows.map((row) => String(row[x])));
  const first = range ? place(Date.parse(range.from)) : 0;
  const last = range ? place(Date.parse(range.to) + DAY - 1) : 0;
  for (const row of [...earlier.values()].flat()) {
    const stamp = temporal ? clock.read(row[x]) : Number.NaN;
    const dated = !Number.isNaN(stamp);
    const now = place(stamp) + apart;
    // What falls outside the days asked for, or in a category no longer drawn, has no place on the chart.
    if (dated ? now < first || now > last : !drawn.has(String(row[x]))) continue;
    const own: Record<string, unknown> = { [x]: row[x], [BEFORE]: how.figure(row) ?? null };
    if (dated) {
      own[x] = clock.write(within ? now : dateAt(now, period, stamps[0] as number));
    }
    for (const name of others) own[name] = row[name];
    for (const name of measured) own[name] = how.fill ? 0 : null;
    out.push(own);
  }
  if (!temporal) return out;
  if (!how.fill) return byDate(out, x, clock);
  out = fillGapsIn(out, x, measured, how.series, { period: how.period, span: how.span });
  if (!range) return out;
  const [from, to] = [place(start), place(start + days * DAY - 1)];
  for (const row of out) {
    const at = place(clock.read(row[x])) - apart;
    if (row[BEFORE] === null && at >= from && at <= to) row[BEFORE] = 0;
  }
  return out;
}

/** What is along the bottom, in the order asked: the biggest total first, the smallest, or by name. */
export function orderRows(
  rows: Record<string, unknown>[],
  x: string,
  measured: readonly string[],
  how: "biggest" | "smallest" | "label",
  /** What a value is called, where it is not itself (a reference's row by its name). */
  wordsOf: (value: unknown) => string = String,
): Record<string, unknown>[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const key = String(row[x]);
    let sum = totals.get(key) ?? 0;
    for (const name of measured) sum += numberOf(row[name]) ?? 0;
    totals.set(key, sum);
  }
  const rank = (row: Record<string, unknown>) => totals.get(String(row[x])) ?? 0;
  return [...rows].sort((a, b) =>
    how === "label"
      ? wordsOf(a[x]).localeCompare(wordsOf(b[x]))
      : how === "biggest"
        ? rank(b) - rank(a)
        : rank(a) - rank(b),
  );
}

/**
 * What a chart draws: its Vega-Lite spec and the rows, from a summary. The
 * first breakdown goes along the bottom and the second becomes a series each;
 * several values with no second breakdown are a series each too.
 */
export function chartFor(
  config: ChartConfig,
  data: SummaryData,
  /**
   * How big the chart is drawn, when it is known, and how wide a text is on it: bars and labels
   * are sized by it, and a label is tilted or cut short only when it is measured not to fit.
   */
  room: { width?: number; height?: number; measure?: (text: string) => number } = {},
): { spec: object; rows: Record<string, unknown>[]; description: string } {
  const mark = config.mark ?? "bar";
  const typeOf = (name: string) => data.columns.find((column) => column.name === name)?.type;
  const title = (name: string) => labelOf(data.columns, name);
  const x =
    config.x && data.columns.some((c) => c.name === config.x)
      ? config.x
      : (data.breakdowns[0] ?? "");
  const others = data.breakdowns.filter((name) => name !== x);
  const series = others[0];
  const measured =
    config.y && data.columns.some((c) => c.name === config.y) ? [config.y] : [...data.values];
  const y = measured[0] ?? "";
  const axis = config.format ? axisFormat(config.format) : undefined;
  const compared =
    data.previous !== undefined &&
    config.compare !== false &&
    (mark === "line" || mark === "area" || mark === "bar");
  const temporal = TEMPORAL.has(typeOf(x) ?? "");
  // Several values and no second breakdown: folded into one series each, named by the value.
  const several = measured.length > 1 && !series;
  // Each value folded into a series is named as its column is labelled ("Waiting for a free
  // worker"), not by its name with the underscores spaced out ("wait busy max").
  const folded = {
    transform: [
      { fold: measured, as: ["series", "value"] },
      { calculate: seriesLabels(measured, title), as: "series" },
    ],
  };

  let rows = data.rows.map((row) => {
    const copy: Record<string, unknown> = { ...row };
    for (const name of measured) {
      const value = numberOf(row[name]);
      if (value !== undefined) copy[name] = value / (axis?.divide ?? 1);
    }
    return copy;
  });
  // A series, and a category that is a choice, are named as people read them ("No show"), by the
  // choice's own label; one that is a reference, by the name of the row it points to ("Riverside").
  // The rows keep the stored value, which is what a click on a mark gives.
  const infoOf = (name: string | undefined) => data.columns.find((c) => c.name === name);
  const nameField = (name: string | undefined, always: boolean): string | undefined => {
    if (name === undefined || TEMPORAL.has(typeOf(name) ?? "") || typeOf(name) === "number") {
      return name;
    }
    const info = infoOf(name);
    const pointed = info?.type === "reference" ? data.names?.[name] : undefined;
    if (!always && info?.type !== "enum" && !pointed) return name;
    const field = `${name}_label`;
    for (const row of rows) {
      const value = row[name];
      if (value === null || value === undefined) continue;
      row[field] = pointed ? (pointed[String(value)] ?? String(value)) : choiceWords(info, value);
    }
    return field;
  };
  const period = data.buckets?.[x];
  const span = x === data.breakdowns[0] ? data.span : undefined;
  if (compared) {
    rows = withBefore(rows, data.previous ?? [], {
      x,
      others,
      measured,
      figure: (row) => {
        const value = numberOf(row[y]);
        return value === undefined ? undefined : value / (axis?.divide ?? 1);
      },
      temporal,
      range: data.compared,
      period,
      fill: temporal && config.fillGaps === true,
      span,
      series,
    });
  } else if (temporal && config.fillGaps && mark !== "scatter" && mark !== "heatmap") {
    rows = fillGapsIn(rows, x, measured, series, { period, span });
  }
  if (!temporal && config.order && (mark === "bar" || mark === "pie")) {
    // By name, a reference is ordered by the name of the row it points to, as it is drawn.
    const pointed =
      data.columns.find((c) => c.name === x)?.type === "reference" ? data.names?.[x] : undefined;
    rows = orderRows(
      rows,
      x,
      measured,
      config.order,
      (value) => pointed?.[String(value)] ?? String(value),
    );
  }

  const xField = nameField(x, false) ?? x;
  const seriesField = nameField(series, true);
  const palette = config.colors && config.colors !== "theme" ? PALETTES[config.colors] : undefined;
  const scale = palette ? { scale: { range: palette } } : {};
  const named = config.axisTitles === true;
  const typed = (text: string | undefined) => (text?.trim() ? text.trim() : undefined);
  const xTitle = typed(config.xTitle) ?? title(x);
  const yTitle = typed(config.yTitle) ?? (axis?.note ? `${title(y)} (${axis.note})` : title(y));
  // The values up the side are written short ("$40k"), as the boards draw them.
  const biggest = Math.max(
    0,
    ...rows.flatMap((row) =>
      [...measured, BEFORE].map((name) => Math.abs(numberOf(row[name]) ?? 0)),
    ),
  );
  const shortFormat = shortAxisFormat(axis?.format, biggest);
  const valueAxis = {
    ...(shortFormat ? { format: shortFormat } : {}),
    grid: true,
    tickCount: config.horizontal === true ? 3 : 4,
  };
  // What is along the bottom, as it fits: tilted or cut short, never one name over the next.
  const count = new Set(rows.map((row) => String(row[x]))).size;
  const plot = Math.max(120, (room.width ?? 560) - 46);
  const band = plot / Math.max(1, count);
  const wide = room.measure ?? ((text: string) => text.length * 5.6);
  const longest = Math.max(
    0,
    ...rows.map((row) => wide(String(row[xField] ?? "").replace(/_/g, " "))),
  );
  const tilted = !temporal && typeOf(x) !== "number" && count > 1 && longest > band * 0.98;
  // A group of rows that have nothing there is "None": no one is to read "null".
  const words = "!isValid(datum.value) ? 'None' : replace(datum.label, regexp('_', 'g'), ' ')";
  const categoryAxis = {
    labelAngle: tilted ? -45 : 0,
    ...(tilted ? { labelAlign: "right", labelBaseline: "top" } : {}),
    // A category is never left out: a name that does not fit is tilted, or cut short.
    labelOverlap: typeOf(x) === "number" ? ("greedy" as const) : false,
    labelLimit: tilted
      ? Math.min(110, Math.max(54, Math.floor(band * 2.4)))
      : Math.max(48, Math.floor(band)),
    labelExpr: words,
    grid: false,
  };
  // Where a bar is, and how much room there is round it: not fatter than a bar of the boards.
  const lyingBars = mark === "bar" && config.horizontal === true;
  const across = lyingBars ? Math.max(60, (room.height ?? 260) - 40) / Math.max(1, count) : band;
  const spacing = lyingBars
    ? Math.min(0.8, Math.max(0.35, 1 - 24 / across))
    : Math.min(0.75, Math.max(0.3, 1 - 56 / band));
  // Periods are each named, by the day they begin: not ticked on hours the data does not have.
  // Bars over time are always so, or they have no room between them.
  const few = temporal && (rows.length <= 12 || mark === "bar") && mark !== "scatter";
  // Periods shorter than a day (hours, five minutes) are named by their time, not by a day that
  // every one of them would repeat.
  const times = temporal
    ? [...new Set(rows.map((row) => Date.parse(String(row[x]))))]
        .filter((stamp) => !Number.isNaN(stamp))
        .sort((a, b) => a - b)
    : [];
  const step = times
    .slice(1)
    .reduce((least, stamp, at) => Math.min(least, stamp - (times[at] as number)), Infinity);
  const timeFormat = step < 86_400_000 ? "%H:%M" : "%b %-d";
  const dayAxis = { labelOverlap: "parity", format: timeFormat, grid: false };
  // As many series to a line as there is room for, about 180 px each: the next go on a line of
  // their own, never cut off at the edge.
  const legend =
    config.legend === "hidden"
      ? { legend: null }
      : {
          legend: {
            title: null,
            labelExpr: words,
            columns: Math.max(1, Math.floor((room.width ?? 560) / 180)),
          },
        };
  const description = `${mark} chart of ${measured.map(title).join(", ")} by ${[x, ...others].map(title).join(" and ")}`;
  const xEncoding = {
    field: xField,
    type:
      mark === "scatter"
        ? typeOf(x) === "number" || typeOf(x) === "integer"
          ? "quantitative"
          : temporal
            ? "temporal"
            : "nominal"
        : few
          ? "ordinal"
          : temporal
            ? "temporal"
            : "nominal",
    title: named ? xTitle : null,
    ...(mark === "bar" && (few || !temporal)
      ? { scale: { paddingInner: spacing, paddingOuter: spacing / 2 } }
      : {}),
    ...(few
      ? {
          sort: null,
          axis: {
            labelAngle: 0,
            labelOverlap: "parity",
            grid: false,
            labelExpr: `!isValid(datum.value) ? 'No date' : utcFormat(toDate(datum.value), '${timeFormat}')`,
          },
          // A row that has only an earlier figure is left out of the marks, not off the axis.
          ...(compared
            ? {
                scale: {
                  domain: [...new Set(rows.map((row) => row[x] ?? null))],
                  ...(mark === "bar" ? { paddingInner: spacing, paddingOuter: spacing / 2 } : {}),
                },
              }
            : {}),
        }
      : temporal
        ? { axis: dayAxis }
        : typeOf(x) === "number"
          ? { axis: { grid: false } }
          : { sort: null, axis: categoryAxis }),
  };

  if (mark === "heatmap") {
    const down = series ?? "";
    return {
      description,
      rows,
      spec: {
        mark: { type: "rect", tooltip: true },
        encoding: {
          x: {
            field: xField,
            type: "ordinal",
            title: named ? xTitle : null,
            sort: null,
            axis: { labelAngle: 0, grid: false },
          },
          y: {
            field: nameField(series, true) ?? down,
            type: "ordinal",
            title: named ? title(down) : null,
            sort: null,
            axis: { grid: false },
          },
          color: {
            field: y,
            type: "quantitative",
            title: title(y),
            ...(config.colors && config.colors !== "theme"
              ? { scale: { range: RAMPS[config.colors] } }
              : {}),
            ...(config.legend === "hidden"
              ? { legend: null }
              : axis
                ? { legend: { format: axis.format } }
                : {}),
          },
        },
      },
    };
  }
  if (mark === "pie") {
    return {
      description,
      rows,
      spec: {
        mark: { type: "arc", tooltip: true },
        encoding: {
          theta: {
            field: y,
            type: "quantitative",
            stack: true,
            ...(axis ? { format: axis.format } : {}),
          },
          color: {
            field: xField,
            type: "nominal",
            title: title(x),
            ...scale,
            // Beside the pie where there is room, under it where there is not.
            ...(config.legend === "hidden"
              ? legend
              : {
                  legend: {
                    ...legend.legend,
                    ...((room.width ?? 600) < 420
                      ? {
                          orient: "bottom",
                          direction: "horizontal",
                          columns: (room.width ?? 600) < 300 ? 2 : 3,
                        }
                      : { orient: "right", direction: "vertical" }),
                  },
                }),
          },
        },
      },
    };
  }
  if (mark === "scatter") {
    return {
      description,
      rows,
      spec: {
        mark: {
          type: "point",
          tooltip: true,
          filled: true,
          ...(palette && !series ? { color: palette[0] } : {}),
        },
        encoding: {
          x: xEncoding,
          y: { field: y, type: "quantitative", title: named ? yTitle : null, axis: valueAxis },
          ...(series
            ? {
                color: {
                  field: seriesField,
                  type: "nominal",
                  title: title(series),
                  ...scale,
                  ...legend,
                },
              }
            : {}),
        },
      },
    };
  }

  const lone =
    rows.length === 1 && (mark === "line" || mark === "area")
      ? Math.max(numberOf(rows[0]?.[y]) ?? 0, numberOf(rows[0]?.[BEFORE]) ?? 0)
      : undefined;
  const color = several ? "series" : seriesField;
  const value = several ? "value" : y;
  const grouped = mark === "bar" && color && config.bars === "grouped";
  const drawing = mark === "line" || mark === "area";
  const base = {
    mark: {
      type: mark,
      tooltip: true,
      // A date with an earlier figure only is stepped over, as one with no row at all is.
      ...(compared ? { invalid: "filter" } : {}),
      ...(drawing ? { interpolate: config.smooth ? "monotone" : "linear" } : {}),
      // A line has always marked its points; an area does when it is asked to, and is filled under its line.
      ...(mark === "line"
        ? { point: config.points === false ? false : { ...RING, size: 44 } }
        : {}),
      ...(mark === "area"
        ? { line: true, point: config.points === true ? { ...RING, size: 44 } : false }
        : {}),
      ...(palette && !color ? { color: palette[0] } : {}),
    },
    encoding: {
      x: xEncoding,
      y: {
        field: value,
        type: "quantitative",
        title: several || !named ? (named ? "" : null) : yTitle,
        axis: valueAxis,
        // One point alone has nothing to be measured against: the scale gives it room.
        ...(lone && lone !== 0
          ? { scale: { domain: lone > 0 ? [0, lone * 1.4] : [lone * 1.4, 0] } }
          : {}),
        ...(mark === "bar" && color ? { stack: grouped ? null : true } : {}),
      },
      ...(color
        ? {
            color: {
              field: color,
              type: "nominal",
              title: several ? "" : title(color),
              ...scale,
              ...legend,
            },
          }
        : {}),
      ...(grouped ? { xOffset: { field: color, type: "nominal" } } : {}),
    },
    ...(several ? folded : {}),
  };
  const lying = lyingBars;
  const drawn = lying
    ? (() => {
        const { x: across, y: up, xOffset, ...rest } = base.encoding as Record<string, unknown>;
        return {
          ...base,
          encoding: {
            ...rest,
            y: {
              ...(across as object),
              axis: { labelOverlap: "greedy", grid: false, labelLimit: 130, labelExpr: words },
            },
            x: up,
            ...(xOffset ? { yOffset: xOffset } : {}),
          },
        };
      })()
    : base;

  const layers: object[] = [];
  if (mark === "line" && !color && !lying) {
    // A soft area under a single line, as the boards draw it.
    const { color: _own, ...place } = drawn.encoding as Record<string, unknown>;
    layers.push({
      mark: {
        type: "area",
        interactive: false,
        ...(compared ? { invalid: "filter" } : {}),
        fillOpacity: 0.08,
        line: false,
        interpolate: config.smooth ? "monotone" : "linear",
        ...(palette ? { color: palette[0] } : {}),
      },
      encoding: place,
      ...(several ? folded : {}),
    });
  }
  layers.push(drawn);
  if (compared && !lying) {
    // The period before, on the same scale: a line for each series, or their total where they are stacked.
    const stacked = !several && color !== undefined && !grouped && mark !== "line";
    const each = !several && color !== undefined && !stacked;
    const before = rows.filter((row) => numberOf(row[BEFORE]) !== undefined);
    const alone = new Set(before.map((row) => String(row[x]))).size === 1;
    layers.push({
      transform: [{ filter: `isValid(datum['${BEFORE}'])` }],
      mark: {
        type: "line",
        strokeDash: [4, 4],
        tooltip: true,
        ...(each ? {} : { color: "currentColor" }),
        opacity: 0.6,
        // One figure alone makes no line: it is marked.
        ...(alone ? { point: true } : {}),
        ...(config.smooth ? { interpolate: "monotone" } : {}),
      },
      encoding: {
        x: xEncoding,
        y: {
          field: BEFORE,
          type: "quantitative",
          title: null,
          ...(stacked ? { aggregate: "sum" } : {}),
        },
        ...(each ? { color: (base.encoding as { color?: object }).color } : {}),
      },
    });
  }
  // The figures on the bars are written only where they fit: a bar narrower than its figure has none.
  const seriesCount = grouped ? new Set(rows.map((row) => String(row[color ?? ""]))).size : 1;
  const barPx = lying ? 99 : (band / Math.max(1, seriesCount)) * (1 - spacing);
  const figure = wide(`${axis ? "$" : ""}${countText(Math.round(biggest))}`) + 4;
  if (config.values && mark === "bar" && barPx >= figure) {
    // The value on each bar: above it, beside it when it lies down, inside its part of a stack.
    const { color: _color, ...place } = drawn.encoding as Record<string, unknown>;
    layers.push({
      mark: {
        type: "text",
        fontSize: 10,
        ...(color
          ? { baseline: "middle" }
          : lying
            ? { align: "left", dx: 4 }
            : { baseline: "bottom", dy: -4 }),
      },
      encoding: {
        ...place,
        text: { field: value, type: "quantitative", format: axis?.format ?? ",~f" },
      },
      ...(several ? folded : {}),
    });
  }
  return { description, rows, spec: layers.length === 1 ? drawn : { layer: layers } };
}
