/**
 * The pivot's drawer (board 15). Data: Measure, Rows and Columns, with a small shaded preview
 * of the grid. Display: its heading, how numbers look, shading, and the totals.
 */
import { DashedAdd, DrawerBlock, DrawerGroup } from "@volvel/ui";
import { formatNumber, type SummaryData } from "@volvel/widgets";
import { headingWords, shadeOf } from "@volvel/widgets-core/views";
import { counted } from "../../format.ts";
import { columnsByGrouping } from "../grouping.ts";
import { BreakdownRow, MeasureRow } from "../measureControls.tsx";
import { columnsOf, writeVisual } from "../queryParts.tsx";
import {
  ConfigToggle,
  type DrawerData,
  groupsOf,
  NumbersRow,
  type Query,
  queryOf,
  type SectionProps,
  sampleSummary,
  TEMPORAL,
} from "./chartShared.tsx";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * What the heading of a column is on a small grid: "Sep" for a month, else as the page says it
 * (a choice by its label, a day as "Nov 16").
 */
function headingOf(
  summary: SummaryData,
  name: string,
  value: unknown,
  bucket: string | undefined,
  dated: boolean,
): string {
  const text = String(value ?? "—");
  if (dated && /^\d{4}-\d{2}-\d{2}/.test(text) && (bucket === "month" || bucket === "quarter")) {
    return MONTHS[Number(text.slice(5, 7)) - 1] ?? text;
  }
  return headingWords(summary.columns, name, value, summary.names);
}

/** The grid the pivot draws, small: the first breakdown down the side, the last across, each cell shaded by its size. */
export function PivotPreview({
  query,
  data,
  format,
  shade = false,
}: {
  query: Query;
  data: DrawerData | undefined;
  format?: Parameters<typeof formatNumber>[1];
  /** Whether the cells are shaded by size: it follows the "Shade cells by size" switch. */
  shade?: boolean;
}) {
  const groups = groupsOf(query);
  const summary = data?.summary ?? sampleSummary(query, data?.counts);
  const across = groups.at(-1);
  const down = groups.length > 1 ? groups[0] : undefined;
  const value = summary.values[0] ?? "";
  if (!across || !down) {
    return (
      <p className="m-0 text-body-sm text-ink-muted">Choose rows and columns to see the grid.</p>
    );
  }
  const acrossName = summary.breakdowns.at(-1) ?? "";
  const downName = summary.breakdowns[0] ?? "";
  const dated = across.type !== undefined && TEMPORAL.has(across.type);
  const columns = [...new Set(summary.rows.map((row) => String(row[acrossName])))].slice(0, 4);
  const rows = [...new Set(summary.rows.map((row) => String(row[downName])))].slice(0, 4);
  const cell = (r: string, c: string) =>
    summary.rows
      .filter((row) => String(row[downName]) === r && String(row[acrossName]) === c)
      .reduce<number | null>((sum, row) => (sum ?? 0) + (Number(row[value]) || 0), null);
  const numbers = rows
    .flatMap((r) => columns.map((c) => cell(r, c)))
    .filter((n): n is number => n !== null);
  const low = Math.min(...numbers);
  const high = Math.max(...numbers);
  return (
    <div
      role="img"
      aria-label={`A grid of ${counted(rows.length, "row")} and ${counted(columns.length, "column")}${shade ? ", shaded by size" : ""}`}
      className="grid items-center gap-1 text-meta text-ink-muted"
      style={{ gridTemplateColumns: `minmax(3rem,auto) repeat(${columns.length}, minmax(0,1fr))` }}
    >
      <span />
      {columns.map((c) => (
        <span key={c} className="truncate px-1">
          {headingOf(summary, acrossName, c, across.bucket, dated)}
        </span>
      ))}
      {rows.map((r) => (
        <div key={r} className="contents">
          <span className="truncate pr-1">
            {headingWords(summary.columns, downName, r, summary.names)}
          </span>
          {columns.map((c) => (
            <span
              key={c}
              className="h-5 truncate rounded-inner px-1 text-right text-tag leading-5 text-ink"
              style={
                shade
                  ? {
                      background: `color-mix(in srgb, var(--color-action) ${Math.round(shadeOf(cell(r, c), low, high) * 100)}%, transparent)`,
                    }
                  : undefined
              }
            >
              {cellWords(cell(r, c), format)}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

/** A cell's number, short: 1.2M, 634k, 87, in the pivot's own format. */
const cellWords = (value: number | null, format: Parameters<typeof formatNumber>[1]): string =>
  value === null
    ? ""
    : formatNumber(value, { ...(format ?? { style: "number" }), notation: "compact" });

/**
 * "Then by": a third breakdown between the rows and the columns. It starts on the column with the
 * fewest kinds of value that the other two do not use, and is changed or removed like the others.
 */
function ThenBy({ env }: { env: SectionProps["env"] }) {
  const query = queryOf(env, "rows");
  if (!query) return null;
  const groups = query.visual.groupBy ?? [];
  const table = env.catalog.tables.find((one) => one.name === query.visual.table);
  const free = columnsOf(env, query.visual).filter(
    (one) => !groups.some((g) => g.column === one.name),
  );
  const best = columnsByGrouping(free, table?.rows)[0];
  if (!best) return null;
  return (
    <div className="p-2">
      <DashedAdd
        onClick={() =>
          writeVisual(
            env,
            "rows",
            {
              ...query.visual,
              groupBy: [
                ...groups.slice(0, 1),
                {
                  column: best.name,
                  ...(TEMPORAL.has(best.type) ? { bucket: "month" as const } : {}),
                },
                ...groups.slice(1),
              ],
            },
            "adding a breakdown",
          )
        }
      >
        Then by
      </DashedAdd>
    </div>
  );
}

export function PivotData({ env, data }: SectionProps) {
  const query = queryOf(env, "rows");
  if (!query) return null;
  const groups = query.visual.groupBy ?? [];
  const columnsAt = Math.max(1, groups.length - 1);
  return (
    <DrawerGroup
      label="What to show"
      note="Same questions as a chart, with rows and columns in place of “for each”."
    >
      <MeasureRow env={env} input="rows" at={0} label="Measure" />
      <BreakdownRow env={env} input="rows" at={0} label="Rows" />
      {groups.length >= 3 ? <BreakdownRow env={env} input="rows" at={1} label="Then by" /> : null}
      <BreakdownRow env={env} input="rows" at={columnsAt} label="Columns" none="Nothing" />
      {groups.length === 2 ? <ThenBy env={env} /> : null}
      <DrawerBlock>
        <PivotPreview
          query={query}
          data={data}
          shade={env.config.shade === true}
          format={env.config.format as Parameters<typeof formatNumber>[1]}
        />
      </DrawerBlock>
    </DrawerGroup>
  );
}

export function PivotDisplay({ env }: SectionProps) {
  const legacy = env.config.totals as boolean | undefined;
  return (
    <DrawerGroup label="Look">
      <NumbersRow env={env} sample={1234} />
      <ConfigToggle env={env} name="shade" label="Shade cells by size" />
      <ConfigToggle
        env={env}
        name="rowTotals"
        label="Total for each row"
        on={(env.config.rowTotals as boolean | undefined) ?? legacy ?? true}
      />
      <ConfigToggle
        env={env}
        name="columnTotals"
        label="Total for each column"
        on={(env.config.columnTotals as boolean | undefined) ?? legacy ?? true}
      />
    </DrawerGroup>
  );
}
