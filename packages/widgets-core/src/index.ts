/**
 * The core pack: the widgets Volvel ships, declared against the same contract
 * any pack uses (`@volvel/widgets`). This file holds their definitions only,
 * which are data; their views are in `../views` and are imported by what
 * draws pages.
 */
import { defineWidget, FORMAT_SCHEMA, type InspectorHint, WidgetRegistry } from "@volvel/widgets";

const hint = (h: InspectorHint) => h;

const FORMAT = FORMAT_SCHEMA;

const RESULT_COLUMN = { type: "string", minLength: 1, maxLength: 130 } as const;

/** The nine places a control may take in its cell, by row then column. */
const PLACES = [
  "top-left",
  "top-center",
  "top-right",
  "middle-left",
  "middle-center",
  "middle-right",
  "bottom-left",
  "bottom-center",
  "bottom-right",
] as const;

/** The tones a badge is drawn in. */
const TONES = ["success", "attention", "danger", "neutral", "action"];

/** An action drawn as a labelled button or row action, with when it may be pressed. */
const LABELLED_ACTIONS = {
  type: "array",
  maxItems: 5,
  items: {
    type: "object",
    properties: {
      id: { type: "string", pattern: "^[a-z][a-z0-9_-]{0,39}$" },
      label: { type: "string", minLength: 1, maxLength: 40 },
      tone: { enum: ["default", "danger"] },
      action: { type: "object" },
    },
    required: ["id", "label", "action"],
    additionalProperties: false,
  },
} as const;

/** What a list's or a table's rows are kept together by, each group under a heading. */
const groupRows = (order: number) =>
  ({
    type: "object",
    properties: {
      column: RESULT_COLUMN,
      // For a date or a time: how long each group is.
      by: { enum: ["day", "week", "month"] },
      descending: { type: "boolean" },
    },
    required: ["column"],
    additionalProperties: false,
    "x-volvel": hint({
      tab: "display",
      group: "Look",
      control: "groupRows",
      of: "rows",
      types: ["date", "timestamp", "enum", "text", "boolean"],
      label: "Group rows by",
      help: "A heading over the rows of each day, week, month or value, with how many there are.",
      order,
    }),
  }) as const;

/** Many rows, dense and sortable. */
export const table = defineWidget({
  type: "core/table",
  version: "1.0.0",
  title: "Table",
  description: "Many records, dense and sortable",
  category: "records",
  icon: "table",
  surfaces: ["app", "dashboard"],
  data: { rows: { shape: "rows" } },
  dataHints: [
    {
      of: "rows",
      controls: [
        { control: "source", label: "Source" },
        {
          control: "conditions",
          label: "Only include",
          help: "For example: Status is Unpaid. Adds to the page filters.",
        },
        { control: "sort", label: "Sorted by", level: "more" },
        { control: "limit", label: "At most", level: "more" },
      ],
    },
  ],
  config: {
    type: "object",
    properties: {
      columns: {
        type: "array",
        maxItems: 50,
        items: {
          type: "object",
          properties: {
            column: RESULT_COLUMN,
            label: { type: "string", maxLength: 60 },
            format: FORMAT,
            // `badge` draws a choice as a chip with a dot, in the tone `badges` gives its value.
            as: { enum: ["text", "bar", "delta", "badge"] },
            // Each value's tone, for `as: "badge"`. A value left out takes its color from the column, or is neutral.
            badges: {
              type: "object",
              maxProperties: 50,
              additionalProperties: { enum: TONES },
            },
            // `right` lines the column up at the right; `auto` does so for numbers.
            align: { enum: ["auto", "right"] },
            // `fixed` gives the column one width, with long values cut short.
            width: { enum: ["auto", "fixed"] },
            // Clicking its heading sorts the rows shown (the rows read, in the browser). On unless `false`; never for a json or several-choice column.
            sortable: { type: "boolean" },
            // A total row at the bottom: the sum of the rows shown.
            total: { type: "boolean" },
            // `false` leaves it out of the list a table becomes on a phone.
            phone: { type: "boolean" },
            hidden: { type: "boolean" },
          },
          required: ["column"],
          additionalProperties: false,
        },
        "x-volvel": hint({
          tab: "display",
          group: "Columns",
          control: "columns",
          of: "rows",
          label: "Columns",
          help: "Drag to change the order. Or click a column's heading on the page.",
          order: 1,
        }),
      },
      groupRows: groupRows(1),
      rowHeight: {
        enum: ["comfortable", "compact"],
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "segmented",
          label: "Row height",
          choices: { comfortable: "Comfortable", compact: "Compact" },
          order: 2,
        }),
      },
      pageSize: {
        type: "integer",
        minimum: 5,
        maximum: 200,
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "number",
          label: "Rows at a time",
          order: 3,
        }),
      },
      empty: {
        type: "string",
        maxLength: 200,
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "text",
          label: "When empty",
          help: "What the table says when there are no rows.",
          order: 4,
        }),
      },
      stripes: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "switch",
          label: "Stripe rows",
          order: 5,
        }),
      },
      filterByColumn: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "switch",
          label: "Viewers can filter by column",
          help: "A filter under each heading narrows the rows the page's filters leave.",
          order: 6,
        }),
      },
      rearrangeColumns: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "switch",
          label: "Viewers can rearrange columns",
          help: "Each person's order is kept for them. Reset columns goes back to this order.",
          order: 7,
        }),
      },
      rowActions: {
        ...LABELLED_ACTIONS,
        "x-volvel": hint({
          tab: "actions",
          group: "Row actions",
          control: "actions",
          label: "Row actions",
          help: "At the end of each row, and in its detail. Each says when it may be pressed.",
          order: 2,
        }),
      },
      buttons: {
        type: "array",
        maxItems: 5,
        items: {
          type: "object",
          properties: {
            id: { type: "string", pattern: "^[a-z][a-z0-9_-]{0,39}$" },
            label: { type: "string", minLength: 1, maxLength: 40 },
            tone: { enum: ["primary", "default", "danger"] },
            action: { type: "object" },
          },
          required: ["id", "label", "action"],
          additionalProperties: false,
        },
        "x-volvel": hint({
          tab: "actions",
          group: "Buttons above the table",
          control: "actions",
          label: "Buttons",
          help: "On the table's heading line. Each says when it may be pressed.",
          order: 3,
        }),
      },
      select: {
        type: "boolean",
        "x-volvel": hint({
          tab: "actions",
          group: "Selecting rows",
          control: "switch",
          label: "Let people select several rows",
          help: "Adds checkboxes and lets a row action run on all of them.",
          order: 4,
        }),
      },
    },
    additionalProperties: false,
  },
  defaults: { pageSize: 25, rowHeight: "comfortable" },
  /** What each setting is, by its path, for the documentation. */
  words: {
    rowHeight: "How tall each row is. `compact` fits more rows.",
    pageSize: "How many rows are drawn at a time, from 5 to 200.",
    stripes: "Shade every other row.",
    filterByColumn:
      "Whether the people who read the table can filter it by a column, under its heading. On unless `false`. Their filters narrow what the page's filters leave, and are kept in the page's address.",
    rearrangeColumns:
      "Whether the people who read the table can put its columns in another order. On unless `false`. Each person's order is kept for them, and Reset columns goes back to the order here.",
    "columns.*.column": "The column of the rows it shows.",
    "columns.*.label": "What the heading says. Left out, the column's own name.",
    "columns.*.as":
      "How a value is drawn: as text, as a bar, as a change with an arrow, or as a chip with a dot in the tone `badges` gives its value.",
    "columns.*.badges":
      "For `as: badge`: each value's tone. A value left out takes its color from the column, or is neutral.",
    "columns.*.align": "`right` lines the column up at the right. `auto` does so for numbers.",
    "columns.*.width": "`fixed` gives the column one width, with long values cut short.",
    "columns.*.sortable":
      "Whether clicking its heading sorts the rows shown. On unless `false`, and never for a column of JSON or of several choices.",
    "columns.*.total": "A total row at the bottom: the sum of the rows shown.",
    "columns.*.phone": "`false` leaves it out of the list a table becomes on a phone.",
    "columns.*.hidden": "Keeps the column in the table's data but does not draw it.",
    empty: "What the table says when there are no rows.",
    "columns.*.format": "How the numbers of the column are written.",
    "columns.*.format.style":
      "How the number is written: as a plain number, as money or as a percentage.",
    "columns.*.format.currency":
      "The currency of money, as its three-letter code, such as `USD`. Money without one is in US dollars.",
    "columns.*.format.minorUnits":
      "The value is kept in the smallest unit, such as cents, and is shown in the whole unit.",
    "columns.*.format.decimals": "How many digits follow the point.",
    "columns.*.format.notation": "`compact` writes 43,120 as 43.1K.",
    "columns.*.format.grouping": "`false` writes 43120, not 43,120.",
    "groupRows.column": "The column the rows are kept together by.",
    "groupRows.by": "For a date or a time: how long each group is, a day, a week or a month.",
    "groupRows.descending": "Newest or biggest group first.",
    "rowActions.*.id":
      "What names this action on the page, and in the permissions. Small letters, digits, `-` and `_`.",
    "rowActions.*.label": "What the button says.",
    "rowActions.*.tone": "How the button looks: `danger` for one that deletes or cannot be undone.",
    "rowActions.*.action":
      "What it does when pressed: an [action](actions), its steps, its confirmation and who may run it.",
    "buttons.*.id":
      "What names this action on the page, and in the permissions. Small letters, digits, `-` and `_`.",
    "buttons.*.label": "What the button says.",
    "buttons.*.tone": "How the button looks: `danger` for one that deletes or cannot be undone.",
    "buttons.*.action":
      "What it does when pressed: an [action](actions), its steps, its confirmation and who may run it.",
  },
  events: { rowClick: { gives: "record", label: "When a row is clicked" } },
  layout: { min: { w: 4, h: 4 }, default: { w: 12, h: 8 }, phone: "list" },
});

/** A place of a list's row, filled with a column. */
const slot = (label: string, order: number, help?: string, types?: readonly string[]) => ({
  ...RESULT_COLUMN,
  "x-volvel": hint({
    tab: "display",
    group: "Each row looks like",
    control: "slots",
    of: "rows",
    label,
    ...(help ? { help } : {}),
    ...(types ? { types } : {}),
    order,
  }),
});

/** Records as rows or cards: a lighter way to browse than a table. */
export const list = defineWidget({
  type: "core/list",
  version: "1.0.0",
  title: "List",
  description: "Records as rows of cards",
  category: "records",
  icon: "list",
  surfaces: ["app", "dashboard"],
  data: { rows: { shape: "rows", sources: ["table", "query"] } },
  dataHints: [
    {
      of: "rows",
      controls: [
        { control: "source", label: "Source" },
        { control: "conditions", label: "Only include" },
        { control: "sort", label: "Sorted by", level: "more" },
        { control: "limit", label: "At most", level: "more" },
      ],
    },
  ],
  config: {
    type: "object",
    properties: {
      title: slot("Title", 1),
      subtitle: slot("Under the title", 2),
      right: slot("Right", 3, "A figure at the right of the row."),
      badge: slot("Badge", 4, "Drawn as a chip with a dot, in its color.", ["enum"]),
      picture: slot("Picture", 5, "A column holding a picture's address.", ["text", "url"]),
      look: {
        enum: ["list", "cards"],
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "segmented",
          label: "Rows",
          choices: { list: "List", cards: "Cards" },
          order: 6,
        }),
      },
      groupRows: groupRows(7),
      rowActions: {
        ...LABELLED_ACTIONS,
        "x-volvel": hint({
          tab: "actions",
          group: "Row actions",
          control: "actions",
          label: "Row actions",
          help: "On each record, and in its detail. Each says when it may be pressed.",
          order: 2,
        }),
      },
    },
    additionalProperties: false,
  },
  defaults: { look: "list" },
  /** What each setting is, by its path, for the documentation. */
  words: {
    title: "The column drawn as the title of each row.",
    subtitle: "The column drawn under the title.",
    look: "Whether the rows are a list or cards.",
    "groupRows.column": "The column the rows are kept together by.",
    "groupRows.by": "For a date or a time: how long each group is, a day, a week or a month.",
    "groupRows.descending": "Newest or biggest group first.",
    "rowActions.*.id":
      "What names this action on the page, and in the permissions. Small letters, digits, `-` and `_`.",
    "rowActions.*.label": "What the button says.",
    "rowActions.*.tone": "How the button looks: `danger` for one that deletes or cannot be undone.",
    "rowActions.*.action":
      "What it does when pressed: an [action](actions), its steps, its confirmation and who may run it.",
  },
  events: { rowClick: { gives: "record", label: "When a record is clicked" } },
  layout: { min: { w: 3, h: 4 }, default: { w: 4, h: 8 }, phone: "stack" },
});

/** Where a summary may come from: the figures (a dashboard only, said where the page is checked) too. */
const SUMMARY_SOURCES = ["table", "query", "sql", "figures"] as const;

/** One number: a total, a count or an average. */
export const stat = defineWidget({
  type: "core/stat",
  version: "1.0.0",
  title: "Stat",
  description: "One number: total, count, average",
  category: "understand",
  icon: "hash",
  surfaces: ["app", "dashboard"],
  data: {
    value: {
      shape: "summary",
      sources: SUMMARY_SOURCES,
      values: { min: 1, max: 1 },
      breakdowns: { min: 0, max: 0 },
    },
  },
  dataHints: [
    {
      of: "value",
      controls: [
        { control: "source", label: "Source" },
        { control: "measure", label: "Value" },
        {
          control: "conditions",
          label: "Only include",
          help: "For example: Status is Unpaid. Adds to the page filters.",
        },
      ],
    },
  ],
  config: {
    type: "object",
    properties: {
      caption: {
        type: "string",
        maxLength: 200,
        "x-volvel": hint({
          tab: "display",
          group: "Heading",
          control: "text",
          label: "Caption",
          help: "Such as “Not yet paid”. {previous} is the number for the period before.",
          order: 1,
        }),
      },
      format: {
        ...FORMAT,
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "format",
          label: "Numbers",
          order: 2,
        }),
      },
      trendBy: {
        type: "string",
        pattern: "^[a-z][a-z0-9_]{0,62}(\\.[a-z][a-z0-9_]{0,62})?$",
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          level: "more",
          control: "column",
          of: "value",
          types: ["date", "timestamp"],
          label: "A line of how it went, by",
          order: 3,
        }),
      },
      compare: {
        type: "boolean",
        description:
          "Compare with the period before. The drawer stores it with `compareTo`, the page's date filter it uses (`withCompare`); the server reads `compareTo`.",
        "x-volvel": hint({
          tab: "display",
          group: "Compare",
          control: "switch",
          label: "Compare with the period before",
          help: "The same length of time, ending where the range starts.",
          order: 4,
        }),
      },
      compareTo: {
        type: "string",
        pattern: "^[a-z][a-z0-9_]{0,54}$",
        "x-volvel": hint({
          tab: "display",
          group: "Compare",
          level: "more",
          control: "filter",
          label: "The range it is compared across",
          help: "A page filter of dates. Set for you when you switch the comparison on.",
          when: { compare: true },
          order: 5,
        }),
      },
      delta: {
        enum: ["percent", "absolute", "points"],
        "x-volvel": hint({
          tab: "display",
          group: "Compare",
          control: "segmented",
          label: "Show change as",
          choices: { percent: "%", absolute: "$", points: "Points" },
          when: { compare: true },
          order: 6,
        }),
      },
      goodWhen: {
        enum: ["up", "down"],
        "x-volvel": hint({
          tab: "display",
          group: "Compare",
          control: "segmented",
          label: "Going up is",
          choices: { up: "Good", down: "Bad" },
          when: { compare: true },
          order: 7,
        }),
      },
    },
    additionalProperties: false,
  },
  /** What each setting is, by its path, for the documentation. */
  words: {
    format: "How the number is written.",
    trendBy: "A column of dates or times: a small line under the number shows how it went, by it.",
    delta:
      "When it is compared with the period before: whether the change is shown as a percentage, as an absolute difference or in percentage points.",
    goodWhen:
      "When it is compared with the period before: whether going up is good news or bad news, which decides the color of the change.",
    "format.style": "How the number is written: as a plain number, as money or as a percentage.",
    "format.currency":
      "The currency of money, as its three-letter code, such as `USD`. Money without one is in US dollars.",
    "format.minorUnits":
      "The value is kept in the smallest unit, such as cents, and is shown in the whole unit.",
    "format.decimals": "How many digits follow the point.",
    "format.notation": "`compact` writes 43,120 as 43.1K.",
    "format.grouping": "`false` writes 43120, not 43,120.",
  },
  events: { click: { gives: "nothing", label: "When it is clicked" } },
  layout: { min: { w: 2, h: 2 }, default: { w: 3, h: 3 }, phone: "stack" },
});

/** A trend or a comparison. */
export const chart = defineWidget({
  type: "core/chart",
  version: "1.0.0",
  title: "Chart",
  description: "A trend or a comparison",
  category: "understand",
  icon: "chart",
  surfaces: ["app", "dashboard"],
  data: {
    rows: {
      shape: "summary",
      sources: SUMMARY_SOURCES,
      values: { min: 1, max: 6 },
      breakdowns: { min: 1, max: 2 },
    },
  },
  dataHints: [
    {
      of: "rows",
      controls: [
        { control: "source", label: "Source" },
        { control: "measure", label: "Measure" },
        {
          control: "breakdown",
          label: "For each",
          help: "The first goes along the bottom; a second splits the chart into colors.",
        },
        {
          control: "conditions",
          label: "Only include",
          help: "For example: Status is Unpaid. Adds to the page filters.",
        },
        { control: "sort", label: "Sorted by", level: "more" },
        { control: "limit", label: "Show at most", level: "more" },
      ],
    },
  ],
  config: {
    type: "object",
    properties: {
      mark: {
        enum: ["line", "bar", "area", "pie", "scatter", "heatmap"],
        "x-volvel": hint({
          tab: "display",
          group: "Chart type",
          control: "tiles",
          label: "Chart type",
          help: "Types that cannot work with the data are grayed (see `chartFits`).",
          choices: {
            bar: "Bar",
            line: "Line",
            area: "Area",
            pie: "Pie",
            scatter: "Scatter",
            heatmap: "Heatmap",
          },
          order: 1,
        }),
      },
      horizontal: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          group: "Chart type",
          control: "switch",
          label: "Bars lie down",
          when: { mark: "bar" },
          order: 2,
        }),
      },
      bars: {
        enum: ["stacked", "grouped"],
        "x-volvel": hint({
          tab: "display",
          group: "Chart type",
          level: "more",
          control: "segmented",
          label: "Several series",
          choices: { stacked: "One on another", grouped: "Side by side" },
          when: { mark: "bar" },
          order: 3,
        }),
      },
      order: {
        enum: ["biggest", "smallest", "label"],
        "x-volvel": hint({
          tab: "data",
          group: "Order",
          control: "choice",
          label: "Bars in order",
          choices: { biggest: "Biggest first", smallest: "Smallest first", label: "By name" },
          help: "Not for a chart over time, which goes in date order.",
          order: 1,
        }),
      },
      fillGaps: {
        type: "boolean",
        "x-volvel": hint({
          tab: "data",
          group: "Over time",
          control: "switch",
          label: "Include periods with nothing",
          help: "Draws them as zero instead of skipping them.",
          order: 2,
        }),
      },
      format: {
        ...FORMAT,
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "format",
          label: "Numbers",
          order: 4,
        }),
      },
      colors: {
        enum: ["theme", "cool", "warm", "mono"],
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "choice",
          label: "Colors",
          choices: { theme: "App theme", cool: "Cool", warm: "Warm", mono: "Grays" },
          order: 5,
        }),
      },
      legend: {
        enum: ["auto", "hidden"],
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "choice",
          label: "Legend",
          choices: { auto: "Automatic", hidden: "Never" },
          order: 6,
        }),
      },
      values: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "switch",
          label: "Show values on bars",
          order: 7,
        }),
      },
      axisTitles: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "switch",
          label: "Show axis titles",
          order: 8,
        }),
      },
      compare: {
        type: "boolean",
        description:
          "Draw the period before. The drawer stores it with `compareTo`, the page's date filter it uses (`withCompare`); the server reads `compareTo`.",
        "x-volvel": hint({
          tab: "display",
          group: "Over time",
          control: "switch",
          label: "Compare with the period before",
          help: "Drawn dashed: the same length of time, ending where this range starts.",
          order: 9,
        }),
      },
      compareTo: {
        type: "string",
        pattern: "^[a-z][a-z0-9_]{0,54}$",
        "x-volvel": hint({
          tab: "display",
          group: "Over time",
          level: "more",
          control: "filter",
          label: "The range it is compared across",
          help: "A page filter of dates. Set for you when you switch the comparison on.",
          when: { compare: true },
          order: 10,
        }),
      },
      smooth: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          group: "Over time",
          control: "switch",
          label: "Smooth the line",
          order: 11,
        }),
      },
      points: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          group: "Over time",
          control: "switch",
          label: "Mark each point",
          order: 12,
        }),
      },
      x: {
        ...RESULT_COLUMN,
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          level: "more",
          control: "column",
          of: "rows",
          label: "Along the bottom",
          help: "Left out: the first breakdown.",
          order: 13,
        }),
      },
      y: {
        ...RESULT_COLUMN,
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          level: "more",
          control: "column",
          of: "rows",
          label: "Up the side",
          help: "Left out: the first value.",
          order: 14,
        }),
      },
      xTitle: {
        type: "string",
        maxLength: 60,
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          level: "more",
          control: "text",
          label: "Title along the bottom",
          when: { axisTitles: true, mark: ["bar", "line", "area", "scatter", "heatmap", null] },
          help: "Left out: the column's name.",
          order: 15,
        }),
      },
      yTitle: {
        type: "string",
        maxLength: 60,
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          level: "more",
          control: "text",
          label: "Title up the side",
          when: { axisTitles: true, mark: ["bar", "line", "area", "scatter", "heatmap", null] },
          help: "Left out: the value's name.",
          order: 16,
        }),
      },
    },
    additionalProperties: false,
  },
  defaults: { mark: "bar", legend: "auto", colors: "theme", axisTitles: false, points: true },
  /** What each setting is, by its path, for the documentation. */
  words: {
    mark: "The kind of chart: bars, a line, an area, a pie, a scatter or a heatmap. A kind the data cannot be drawn as is grayed out in the editor.",
    horizontal: "For bars: lays them down, so that they run across.",
    bars: "For bars with several series: whether they are stacked one on another or side by side.",
    format: "How the numbers are written.",
    colors:
      "The colors the series are drawn in: those of the app's theme, cool ones, warm ones or grays.",
    legend: "Whether the legend is shown when there is more than one series, or never.",
    values: "Writes each bar's value on it.",
    axisTitles: "Writes the name of what each axis measures beside it.",
    compare:
      "Also draws the period before, for a chart over time. It is compared across the date filter `compareTo` names.",
    smooth: "For a line: rounds the corners between points.",
    points: "For a line: marks each point.",
    "format.style": "How the number is written: as a plain number, as money or as a percentage.",
    "format.currency":
      "The currency of money, as its three-letter code, such as `USD`. Money without one is in US dollars.",
    "format.minorUnits":
      "The value is kept in the smallest unit, such as cents, and is shown in the whole unit.",
    "format.decimals": "How many digits follow the point.",
    "format.notation": "`compact` writes 43,120 as 43.1K.",
    "format.grouping": "`false` writes 43120, not 43,120.",
  },
  events: { pointClick: { gives: "group", label: "When someone clicks a point" } },
  layout: { min: { w: 3, h: 4 }, default: { w: 6, h: 6 }, phone: "stack" },
});

/** Values cross-tabulated by two breakdowns. */
export const pivot = defineWidget({
  type: "core/pivot",
  version: "1.0.0",
  title: "Pivot",
  description: "A value across two breakdowns",
  category: "understand",
  icon: "grid",
  surfaces: ["app", "dashboard"],
  data: {
    rows: {
      shape: "summary",
      sources: SUMMARY_SOURCES,
      values: { min: 1, max: 1 },
      breakdowns: { min: 2, max: 3 },
    },
  },
  dataHints: [
    {
      of: "rows",
      controls: [
        { control: "source", label: "Source" },
        { control: "measure", label: "Measure" },
        {
          control: "breakdown",
          label: "Rows and columns",
          help: "The last one goes across the top.",
        },
        { control: "conditions", label: "Only include" },
      ],
    },
  ],
  config: {
    type: "object",
    properties: {
      format: {
        ...FORMAT,
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "format",
          label: "Numbers",
          order: 1,
        }),
      },
      shade: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "switch",
          label: "Shade cells by size",
          order: 2,
        }),
      },
      rowTotals: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "switch",
          label: "Total for each row",
          order: 3,
        }),
      },
      columnTotals: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "switch",
          label: "Total for each column",
          order: 4,
        }),
      },
      totals: {
        type: "boolean",
        description: "Older than rowTotals and columnTotals: both together. They win when set.",
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          level: "more",
          control: "switch",
          label: "Show totals",
          help: "An older setting: the two switches above say it better.",
          when: { totals: false },
          order: 5,
        }),
      },
    },
    additionalProperties: false,
  },
  defaults: { rowTotals: true, columnTotals: true, shade: true },
  /** What each setting is, by its path, for the documentation. */
  words: {
    format: "How the numbers are written.",
    shade: "Shades each cell by how big its number is.",
    rowTotals: "Adds a column with the total of each row.",
    columnTotals: "Adds a row with the total of each column.",
    "format.style": "How the number is written: as a plain number, as money or as a percentage.",
    "format.currency":
      "The currency of money, as its three-letter code, such as `USD`. Money without one is in US dollars.",
    "format.minorUnits":
      "The value is kept in the smallest unit, such as cents, and is shown in the whole unit.",
    "format.decimals": "How many digits follow the point.",
    "format.notation": "`compact` writes 43,120 as 43.1K.",
    "format.grouping": "`false` writes 43120, not 43,120.",
  },
  events: { cellClick: { gives: "group", label: "When a cell is clicked" } },
  layout: { min: { w: 4, h: 4 }, default: { w: 6, h: 7 }, phone: "stack" },
});

/** Headings, instructions and help, in Markdown. */
export const text = defineWidget({
  type: "core/text",
  version: "1.0.0",
  title: "Text",
  description: "Notes and help",
  category: "content",
  icon: "text",
  surfaces: ["app", "dashboard"],
  data: {},
  config: {
    type: "object",
    properties: {
      text: {
        type: "string",
        maxLength: 10000,
        "x-volvel": hint({
          tab: "display",
          control: "markdown",
          label: "Text",
          help: "Markdown, with the documentation's alerts, steps, tabs and folds.",
          order: 1,
        }),
      },
      look: {
        enum: ["plain", "note", "warning", "tip"],
        "x-volvel": hint({
          tab: "display",
          group: "Style",
          control: "tiles",
          label: "Style",
          choices: { plain: "Plain", note: "Note", warning: "Warning", tip: "Tip" },
          order: 0,
        }),
      },
      height: {
        enum: ["fit", "set"],
        "x-volvel": hint({
          tab: "display",
          group: "Size",
          control: "segmented",
          label: "Height",
          help: "Set by hand keeps the height it is dragged to, and longer text scrolls inside it.",
          choices: { fit: "Fits the text", set: "Set by hand" },
          order: 2,
        }),
      },
    },
    additionalProperties: false,
  },
  defaults: { text: "", look: "plain", height: "fit" },
  /** What each setting is, by its path, for the documentation. */
  words: {
    look: "How the text is framed: plain, as a note, as a warning or as a tip.",
  },
  events: {},
  layout: { min: { w: 2, h: 1 }, default: { w: 6, h: 2 }, phone: "stack" },
});

/** One action: update a record, open a page, run a flow. */
export const button = defineWidget({
  type: "core/button",
  version: "1.0.0",
  title: "Button",
  description: "One action",
  category: "action",
  icon: "button",
  surfaces: ["app"],
  data: {},
  config: {
    type: "object",
    properties: {
      label: {
        type: "string",
        minLength: 1,
        maxLength: 40,
        "x-volvel": hint({
          tab: "display",
          group: "Label",
          control: "text",
          label: "Says",
          order: 1,
        }),
      },
      icon: {
        type: "string",
        maxLength: 40,
        "x-volvel": hint({
          tab: "display",
          group: "Label",
          control: "icon",
          label: "Icon",
          order: 2,
        }),
      },
      tone: {
        enum: ["primary", "default", "quiet", "danger"],
        "x-volvel": hint({
          tab: "display",
          group: "Style",
          control: "tiles",
          label: "Style",
          choices: { primary: "Main", default: "Normal", quiet: "Quiet", danger: "Danger" },
          order: 3,
        }),
      },
      full: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          group: "Style",
          control: "switch",
          label: "Full width",
          order: 4,
        }),
      },
      place: {
        enum: PLACES,
        "x-volvel": hint({
          tab: "display",
          group: "Style",
          control: "position",
          label: "Place in its cell",
          help: "Where the button sits when its cell is bigger than it.",
          order: 5,
        }),
      },
    },
    required: ["label"],
    additionalProperties: false,
  },
  defaults: { label: "Do it", tone: "primary", place: "middle-left" },
  /** What each setting is, by its path, for the documentation. */
  words: {
    label: "What the button says.",
    icon: "The name of an icon from the console's set, drawn beside the label.",
    tone: "How the button looks: the main one, a normal one, a quiet one, or a danger one.",
    full: "Draws the button across the whole width of its cell.",
  },
  events: { click: { gives: "nothing", label: "When clicked" } },
  layout: {
    min: { w: 2, h: 1 },
    default: { w: 3, h: 1 },
    max: { w: 12, h: 2 },
    phone: "stack",
    frame: "none",
  },
});

/** One record: its fields, and what can be done with it. */
export const detail = defineWidget({
  type: "core/detail",
  version: "1.0.0",
  title: "Record detail",
  description: "One record: fields and actions",
  category: "records",
  icon: "detail",
  surfaces: ["app"],
  data: { record: { shape: "record", label: "Record", sources: ["table"] } },
  dataHints: [{ of: "record", controls: [{ control: "source", label: "Record" }] }],
  config: {
    type: "object",
    properties: {
      heading: {
        ...RESULT_COLUMN,
        "x-volvel": hint({
          tab: "display",
          control: "column",
          of: "record",
          label: "Heading",
          order: 1,
        }),
      },
      status: {
        ...RESULT_COLUMN,
        "x-volvel": hint({
          tab: "display",
          control: "column",
          of: "record",
          types: ["enum"],
          label: "Status",
          help: "Drawn as a chip beside the heading.",
          order: 2,
        }),
      },
      figure: {
        ...RESULT_COLUMN,
        "x-volvel": hint({
          tab: "display",
          control: "column",
          of: "record",
          types: ["number", "integer"],
          level: "more",
          label: "Big figure",
          help: "Written large under the heading. Left out, the first money field is.",
          order: 3,
        }),
      },
      // The tones the status chip gives each value: those of the table the detail was made from.
      statusBadges: {
        type: "object",
        maxProperties: 50,
        additionalProperties: { enum: TONES },
        "x-volvel": hint({
          tab: "display",
          control: "fields",
          of: "record",
          level: "more",
          label: "Status colors",
          order: 9,
        }),
      },
      fields: {
        type: "array",
        maxItems: 50,
        items: {
          type: "object",
          properties: {
            column: RESULT_COLUMN,
            label: { type: "string", maxLength: 60 },
            format: FORMAT,
            // Carried over from the table a detail is made from: a choice drawn as a chip.
            as: { enum: ["text", "badge"] },
            badges: { type: "object", maxProperties: 50, additionalProperties: { enum: TONES } },
            section: { type: "string", maxLength: 60 },
            hidden: { type: "boolean" },
          },
          required: ["column"],
          additionalProperties: false,
        },
        "x-volvel": hint({
          tab: "display",
          control: "fields",
          of: "record",
          group: "Fields",
          label: "Fields",
          help: "Drag to change the order. A section starts a new group.",
          order: 3,
        }),
      },
      across: {
        enum: [1, 2, 3],
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "segmented",
          label: "Fields across",
          choices: { "1": "1", "2": "2", "3": "3" },
          order: 4,
        }),
      },
      edit: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "switch",
          label: "Let people edit fields in place",
          help: "Otherwise editing goes through the Edit button.",
          order: 5,
        }),
      },
      editBy: {
        type: "object",
        description:
          "Who may edit fields in place: the groups, by path. Left out: anyone who can open the page. Checked on the server.",
        properties: {
          groups: {
            type: "array",
            minItems: 1,
            maxItems: 10,
            items: { type: "string", maxLength: 255 },
          },
        },
        required: ["groups"],
        additionalProperties: false,
        // Drawn by the Rules tab, as who may run an action is.
        "x-volvel": hint({
          tab: "rules",
          control: "groups",
          label: "Who can edit",
          when: { edit: true },
          order: 1,
        }),
      },
      actions: {
        type: "array",
        maxItems: 6,
        items: {
          type: "object",
          properties: {
            id: { type: "string", pattern: "^[a-z][a-z0-9_-]{0,39}$" },
            label: { type: "string", minLength: 1, maxLength: 40 },
            tone: { enum: ["primary", "default", "quiet", "danger"] },
            icon: { type: "string", maxLength: 40 },
            action: { type: "object" },
          },
          required: ["id", "label", "action"],
          additionalProperties: false,
        },
        "x-volvel": hint({
          tab: "actions",
          control: "actions",
          label: "Actions",
          help: "Buttons on the record. Each says when it may be pressed.",
          order: 1,
        }),
      },
    },
    additionalProperties: false,
  },
  defaults: { across: 2 },
  /** What each setting is, by its path, for the documentation. */
  words: {
    heading: "The column drawn as the heading of the record.",
    statusBadges: "The tone of the chip each value of the status is drawn in, by the value.",
    across: "How many fields are drawn side by side: 1, 2 or 3.",
    "fields.*.column": "The column of the record it shows.",
    "fields.*.label": "What the field is called. Left out, the column's own name.",
    "fields.*.as":
      "How the value is drawn: as text, or as a chip with a dot in the tone `badges` gives it.",
    "fields.*.badges": "For `as: badge`: each value's tone.",
    "fields.*.section": "The heading of the group of fields it is drawn under.",
    "fields.*.hidden": "Keeps the field out of what is drawn.",
    "editBy.groups": "The groups, each by its path, whose members may edit fields in place.",
    "fields.*.format": "How the numbers of the field are written.",
    "fields.*.format.style":
      "How the number is written: as a plain number, as money or as a percentage.",
    "fields.*.format.currency":
      "The currency of money, as its three-letter code, such as `USD`. Money without one is in US dollars.",
    "fields.*.format.minorUnits":
      "The value is kept in the smallest unit, such as cents, and is shown in the whole unit.",
    "fields.*.format.decimals": "How many digits follow the point.",
    "fields.*.format.notation": "`compact` writes 43,120 as 43.1K.",
    "fields.*.format.grouping": "`false` writes 43120, not 43,120.",
    "actions.*.id":
      "What names this action on the page, and in the permissions. Small letters, digits, `-` and `_`.",
    "actions.*.label": "What the button says.",
    "actions.*.tone": "How the button looks: `danger` for one that deletes or cannot be undone.",
    "actions.*.action":
      "What it does when pressed: an [action](actions), its steps, its confirmation and who may run it.",
    "actions.*.icon": "The name of an icon from the console's set, drawn beside the label.",
  },
  events: {},
  layout: { min: { w: 3, h: 4 }, default: { w: 6, h: 8 }, phone: "stack" },
});

/** Create or edit a record: its fields from the table, checked as the table says. */
export const form = defineWidget({
  type: "core/form",
  version: "1.0.0",
  title: "Form",
  description: "Create or edit a record",
  category: "records",
  icon: "form",
  surfaces: ["app"],
  data: {
    record: {
      shape: "record",
      label: "Record",
      sources: ["table"],
    },
  },
  dataHints: [{ of: "record", controls: [{ control: "source", label: "Table" }] }],
  config: {
    type: "object",
    properties: {
      mode: {
        enum: ["create", "edit"],
        "x-volvel": hint({
          tab: "data",
          control: "segmented",
          label: "What it does",
          choices: { create: "Makes a new record", edit: "Changes the record that is open" },
          order: 1,
        }),
      },
      fields: {
        type: "array",
        minItems: 1,
        maxItems: 50,
        items: {
          type: "object",
          properties: {
            column: RESULT_COLUMN,
            label: { type: "string", maxLength: 60 },
            help: { type: "string", maxLength: 200 },
            section: { type: "string", maxLength: 60 },
            required: { type: "boolean" },
            format: FORMAT,
            /** What the field starts with when a record is made: today, the person filling it in, or a fixed value. */
            initial: {
              type: "object",
              properties: {
                kind: { enum: ["today", "me", "value"] },
                as: { enum: ["email", "name", "id"] },
                value: {},
              },
              required: ["kind"],
              additionalProperties: false,
            },
          },
          required: ["column"],
          additionalProperties: false,
        },
        "x-volvel": hint({
          tab: "display",
          control: "fields",
          of: "record",
          label: "Fields",
          help: "Drag to change the order. The control for each is picked from its column's type.",
          order: 1,
        }),
      },
      submitLabel: {
        type: "string",
        minLength: 1,
        maxLength: 40,
        "x-volvel": hint({ tab: "display", control: "text", label: "The button says", order: 2 }),
      },
      submit: {
        type: "object",
        "x-volvel": hint({
          tab: "actions",
          control: "action",
          label: "When it is sent",
          help: "Saves the fields, then does what follows: close, say something, open a page.",
          order: 1,
        }),
      },
    },
    required: ["mode", "fields", "submit"],
    additionalProperties: false,
  },
  defaults: { mode: "create", submitLabel: "Save" },
  /** What each setting is, by its path, for the documentation. */
  words: {
    mode: "`create` makes a new record from what is entered, and `edit` changes the record that is open.",
    submitLabel: "What the button that sends the form says.",
    "fields.*.column":
      "The column of the table the field fills in. Its control is picked from the column's type.",
    "fields.*.label": "What the field is called. Left out, the column's own name.",
    "fields.*.help": "A line under the field that says what to put in it.",
    "fields.*.section": "The heading of the group of fields it is drawn under.",
    "fields.*.required": "The form is not sent while the field is empty.",
    "fields.*.initial": "What the field starts with when a record is made.",
    "fields.*.initial.kind":
      "`today` is today's date, `me` is the person filling the form in, and `value` is the fixed `value`.",
    "fields.*.initial.as":
      "For `me`: what of the person is used, their email, their name or their ID.",
    "fields.*.initial.value": "For `value`: what the field starts with.",
    "fields.*.format": "How the numbers of the field are written.",
    "fields.*.format.style":
      "How the number is written: as a plain number, as money or as a percentage.",
    "fields.*.format.currency":
      "The currency of money, as its three-letter code, such as `USD`. Money without one is in US dollars.",
    "fields.*.format.minorUnits":
      "The value is kept in the smallest unit, such as cents, and is shown in the whole unit.",
    "fields.*.format.decimals": "How many digits follow the point.",
    "fields.*.format.notation": "`compact` writes 43,120 as 43.1K.",
    "fields.*.format.grouping": "`false` writes 43120, not 43,120.",
  },
  events: {},
  layout: { min: { w: 3, h: 4 }, default: { w: 6, h: 8 }, phone: "stack" },
});

const ID = "^[a-z][a-z0-9_-]{0,39}$";

/** A heading over widgets placed in it, on its own grid; it may fold. */
export const section = defineWidget({
  type: "core/section",
  version: "1.0.0",
  title: "Section",
  description: "Heading over widgets",
  category: "organize",
  icon: "section",
  surfaces: ["app", "dashboard"],
  role: "container",
  data: {},
  config: {
    type: "object",
    properties: {
      look: {
        enum: ["plain", "card"],
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "segmented",
          label: "Style",
          choices: { plain: "Plain", card: "Card" },
          order: 1,
        }),
      },
      folds: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "switch",
          label: "Can be collapsed",
          help: "Whoever reads the page may fold it away. A reload keeps it as they left it.",
          order: 2,
        }),
      },
      folded: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          control: "switch",
          label: "Starts folded",
          when: { folds: true },
          order: 3,
        }),
      },
    },
    additionalProperties: false,
  },
  defaults: { folds: false, look: "plain" },
  /** What each setting is, by its path, for the documentation. */
  words: {
    look: "Whether the section is drawn plain or on a card.",
    folded: "For a section that folds: whether it starts folded.",
  },
  events: {},
  layout: { min: { w: 3, h: 2 }, default: { w: 12, h: 6 }, phone: "stack" },
});

/** Views of one place, one at a time: each tab holds its own widgets. */
export const tabs = defineWidget({
  type: "core/tabs",
  version: "1.0.0",
  title: "Tabs",
  description: "Views in one place",
  category: "organize",
  icon: "tabs",
  surfaces: ["app", "dashboard"],
  role: "container",
  data: {},
  config: {
    type: "object",
    properties: {
      tabs: {
        type: "array",
        minItems: 1,
        maxItems: 8,
        items: {
          type: "object",
          properties: {
            id: { type: "string", pattern: ID },
            title: { type: "string", minLength: 1, maxLength: 40 },
          },
          required: ["id", "title"],
          additionalProperties: false,
        },
        "x-volvel": hint({
          tab: "display",
          control: "tabs",
          label: "Tabs",
          group: "Tabs",
          help: "Each tab holds its own widgets. Drag a widget onto a tab to put it there.",
          order: 1,
        }),
      },
      opensFirst: {
        type: "string",
        pattern: ID,
        "x-volvel": hint({
          tab: "display",
          group: "Tabs",
          control: "text",
          label: "Opens first",
          help: "The id of the tab that opens when the address and memory say nothing.",
          order: 2,
        }),
      },
      look: {
        enum: ["underline", "pills"],
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "segmented",
          label: "Style",
          choices: { underline: "Underline", pills: "Pills" },
          order: 3,
        }),
      },
      remember: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "switch",
          label: "Remember the last tab",
          help: "Per person, on this device.",
          order: 4,
        }),
      },
    },
    required: ["tabs"],
    additionalProperties: false,
  },
  defaults: {
    tabs: [
      { id: "first", title: "First" },
      { id: "second", title: "Second" },
    ],
    look: "underline",
  },
  /** What each setting is, by its path, for the documentation. */
  words: {
    look: "Whether the tabs are drawn with an underline or as pills.",
    "tabs.*.id": "What names the tab, and what the widgets placed in it are kept under.",
    "tabs.*.title": "What the tab says.",
  },
  events: {},
  layout: { min: { w: 4, h: 3 }, default: { w: 12, h: 8 }, phone: "stack" },
});

/**
 * A search box and filters whoever reads the page sets. Every widget of the page whose
 * data is bound to one of its filters is narrowed by it. A page's filters are only here.
 */
export const filter = defineWidget({
  type: "core/filter",
  version: "1.0.0",
  title: "Search and filter",
  description: "Narrow the page",
  category: "organize",
  icon: "filter",
  surfaces: ["app", "dashboard"],
  role: "filters",
  data: {},
  config: {
    type: "object",
    properties: {
      filters: {
        type: "array",
        minItems: 1,
        maxItems: 8,
        // Each one's shape is checked by the manifest, as a page filter.
        items: { type: "object" },
        "x-volvel": hint({
          tab: "display",
          control: "pageFilters",
          group: "Filters",
          label: "Filters",
          help: "A search box, or a filter by a column. Widgets whose table has the column follow it.",
          order: 1,
        }),
      },
      sit: {
        enum: ["row", "button"],
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "segmented",
          label: "Filters sit",
          choices: { row: "In a row", button: "Behind a button" },
          order: 0,
        }),
      },
      reset: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          control: "switch",
          label: "Offer \u201cClear\u201d",
          help: "A button that puts every filter here back to how it starts.",
          order: 1,
        }),
      },
    },
    required: ["filters"],
    additionalProperties: false,
  },
  defaults: {
    filters: [{ name: "search", type: "search", label: "Search" }],
    reset: true,
    sit: "row",
  },
  /** What each setting is, by its path, for the documentation. */
  words: {
    sit: "Whether the filters sit in a row, or behind a button that opens them.",
  },
  events: {},
  layout: {
    min: { w: 3, h: 1 },
    default: { w: 12, h: 2 },
    max: { w: 12, h: 4 },
    phone: "stack",
    frame: "none",
  },
});

/** Related buttons as one toolbar; those that don't fit go under "More". */
export const actions = defineWidget({
  type: "core/actions",
  version: "1.0.0",
  title: "Action group",
  description: "Buttons as a toolbar",
  category: "action",
  icon: "actions",
  surfaces: ["app"],
  data: {},
  config: {
    type: "object",
    properties: {
      actions: {
        type: "array",
        minItems: 1,
        maxItems: 8,
        items: {
          type: "object",
          properties: {
            id: { type: "string", pattern: ID },
            label: { type: "string", minLength: 1, maxLength: 40 },
            tone: { enum: ["primary", "default", "quiet", "danger"] },
            icon: { type: "string", maxLength: 40 },
            action: { type: "object" },
          },
          required: ["id", "label", "action"],
          additionalProperties: false,
        },
        "x-volvel": hint({
          tab: "display",
          group: "Buttons",
          control: "actions",
          label: "Buttons",
          help: "In order; the first is the main one. Each says when it may be pressed.",
          order: 1,
        }),
      },
      lineUp: {
        enum: ["left", "right", "spread"],
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "segmented",
          label: "Line up",
          choices: { left: "Left", right: "Right", spread: "Spread" },
          order: 1,
        }),
      },
      showUpTo: {
        type: "integer",
        minimum: 1,
        maximum: 8,
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "number",
          label: "Show up to",
          help: "This many buttons, the rest in a \u22ef menu.",
          order: 2,
        }),
      },
      place: {
        enum: PLACES,
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "position",
          label: "Place in its cell",
          order: 3,
        }),
      },
    },
    required: ["actions"],
    additionalProperties: false,
  },
  defaults: {
    actions: [
      {
        id: "first",
        label: "Do it",
        tone: "primary",
        action: { steps: [{ do: "message", text: "Done" }] },
      },
    ],
    lineUp: "left",
    showUpTo: 3,
    place: "middle-left",
  },
  /** What each setting is, by its path, for the documentation. */
  words: {
    lineUp: "Where the buttons sit in the widget: at the left, at the right, or spread across it.",
    place: "Where the widget sits in its cell, by row and then column.",
    "actions.*.id":
      "What names this action on the page, and in the permissions. Small letters, digits, `-` and `_`.",
    "actions.*.label": "What the button says.",
    "actions.*.tone": "How the button looks: `danger` for one that deletes or cannot be undone.",
    "actions.*.action":
      "What it does when pressed: an [action](actions), its steps, its confirmation and who may run it.",
    "actions.*.icon": "The name of an icon from the console's set, drawn beside the label.",
  },
  events: {},
  layout: {
    min: { w: 2, h: 1 },
    default: { w: 6, h: 1 },
    max: { w: 12, h: 2 },
    phone: "stack",
    frame: "none",
  },
});

/** Progress toward a target: a number, a bar and the share reached. */
export const goal = defineWidget({
  type: "core/goal",
  version: "1.0.0",
  title: "Goal",
  description: "How far a number is toward a target",
  category: "understand",
  icon: "target",
  surfaces: ["app", "dashboard"],
  // The second value, when there is one, is where `goalFrom` reads the goal: a column of the source, summed or the like.
  data: {
    value: {
      shape: "summary",
      sources: SUMMARY_SOURCES,
      values: { min: 1, max: 2 },
      breakdowns: { min: 0, max: 0 },
    },
  },
  dataHints: [
    {
      of: "value",
      controls: [
        { control: "source", label: "Source" },
        { control: "measure", label: "Value" },
        { control: "conditions", label: "Only include", help: "For example: Status is Paid." },
      ],
    },
  ],
  config: {
    type: "object",
    properties: {
      target: {
        type: "number",
        exclusiveMinimum: 0,
        "x-volvel": hint({
          tab: "data",
          group: "Progress",
          control: "number",
          label: "Goal",
          help: "A fixed amount. Or take it from a column below.",
          order: 1,
        }),
      },
      goalFrom: {
        type: "string",
        minLength: 1,
        maxLength: 130,
        "x-volvel": hint({
          tab: "data",
          group: "Progress",
          control: "column",
          of: "value",
          types: ["number", "integer"],
          label: "Goal from a column",
          help: "A column of the result, such as a monthly target. It wins over the fixed amount.",
          order: 2,
        }),
      },
      label: {
        type: "string",
        maxLength: 200,
        "x-volvel": hint({
          tab: "display",
          group: "Heading",
          control: "text",
          label: "A line under it",
          help: "Such as “of $60,000 this month”.",
          order: 1,
        }),
      },
      format: {
        ...FORMAT,
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "format",
          label: "Numbers",
          order: 2,
        }),
      },
      percent: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "switch",
          label: "Show the percentage",
          order: 2.5,
        }),
      },
      reached: {
        enum: ["green", "none"],
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          control: "segmented",
          label: "When reached, the bar",
          choices: { green: "Turns green", none: "Stays" },
          order: 3,
        }),
      },
      goodWhen: {
        enum: ["up", "down"],
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          level: "more",
          control: "segmented",
          label: "Good news is",
          choices: { up: "Up", down: "Down" },
          order: 4,
        }),
      },
      bands: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          group: "Look",
          level: "more",
          control: "switch",
          label: "Color by how close",
          help: "Green when it is going well, amber when it is close, red when it is not.",
          order: 5,
        }),
      },
    },
    additionalProperties: false,
  },
  defaults: { goodWhen: "up", bands: false, reached: "green", percent: true },
  /** What each setting is, by its path, for the documentation. */
  words: {
    format: "How the numbers are written.",
    percent: "Writes how far it has come as a percentage.",
    reached: "When the goal is reached: whether the bar turns green or stays as it was.",
    goodWhen: "Whether getting closer to the goal means the figure going up or going down.",
    "format.style": "How the number is written: as a plain number, as money or as a percentage.",
    "format.currency":
      "The currency of money, as its three-letter code, such as `USD`. Money without one is in US dollars.",
    "format.minorUnits":
      "The value is kept in the smallest unit, such as cents, and is shown in the whole unit.",
    "format.decimals": "How many digits follow the point.",
    "format.notation": "`compact` writes 43,120 as 43.1K.",
    "format.grouping": "`false` writes 43120, not 43,120.",
  },
  events: { click: { gives: "nothing", label: "When it is clicked" } },
  layout: { min: { w: 2, h: 2 }, default: { w: 3, h: 3 }, phone: "stack" },
});

/**
 * Requests waiting for a decision: the approval steps of the workspace's flows, to approve or
 * reject from the page. It reads for a member only, by their own standing, and decides through
 * its own route (decision 0007); who may decide is set on the flow's step, not here.
 */
export const approvals = defineWidget({
  type: "core/approvals",
  version: "1.0.0",
  title: "Approvals",
  description: "Requests waiting for a decision",
  category: "action",
  icon: "approvals",
  surfaces: ["app"],
  data: { requests: { shape: "approvals", label: "Which requests", sources: ["approvals"] } },
  initialData: { requests: { source: { approvals: { whose: "mine" } } } },
  config: {
    type: "object",
    properties: {
      look: {
        enum: ["rows", "cards", "queue"],
        "x-volvel": hint({
          tab: "display",
          group: "Looks like",
          control: "tiles",
          label: "Looks like",
          choices: { rows: "Rows", cards: "Cards", queue: "Queue" },
          order: 1,
        }),
      },
      fields: {
        type: "array",
        maxItems: 12,
        items: {
          type: "object",
          properties: {
            name: { type: "string", minLength: 1, maxLength: 80 },
            label: { type: "string", maxLength: 60 },
            hidden: { type: "boolean" },
          },
          required: ["name"],
          additionalProperties: false,
        },
        "x-volvel": hint({
          tab: "display",
          group: "What each shows",
          control: "fields",
          label: "What each shows",
          help: "The step's own details, in order. Left alone, the first four.",
          order: 2,
        }),
      },
      opens: {
        enum: ["sheet", "modal", "nothing"],
        "x-volvel": hint({
          tab: "display",
          group: "Looks like",
          control: "segmented",
          label: "A click opens",
          // The Queue look has the request open beside its list: a click opens nothing there.
          when: { look: ["rows", "cards", null] },
          choices: { sheet: "Sheet", modal: "Modal", nothing: "None" },
          order: 1.5,
        }),
      },
      decided: {
        type: "boolean",
        "x-volvel": hint({
          tab: "display",
          group: "Decided ones",
          control: "switch",
          label: "Show decided ones",
          help: "A Waiting and Decided switch, with who decided and why.",
          order: 4,
        }),
      },
      empty: {
        type: "string",
        maxLength: 120,
        "x-volvel": hint({
          tab: "display",
          group: "Decided ones",
          control: "text",
          label: "When nothing waits",
          order: 5,
        }),
      },
      approveLabel: {
        type: "string",
        minLength: 1,
        maxLength: 30,
        "x-volvel": hint({
          tab: "actions",
          group: "Deciding",
          control: "text",
          label: "Approve says",
          order: 1,
        }),
      },
      rejectLabel: {
        type: "string",
        minLength: 1,
        maxLength: 30,
        "x-volvel": hint({
          tab: "actions",
          group: "Deciding",
          control: "text",
          label: "Reject says",
          order: 2,
        }),
      },
      askWhy: {
        enum: ["never", "rejecting", "always"],
        "x-volvel": hint({
          tab: "actions",
          group: "Deciding",
          control: "segmented",
          label: "Ask why",
          choices: { never: "Never", rejecting: "Rejecting", always: "Always" },
          order: 3,
        }),
      },
      confirm: {
        type: "boolean",
        "x-volvel": hint({
          tab: "actions",
          group: "Deciding",
          control: "switch",
          label: "Ask before approving",
          order: 4,
        }),
      },
      advance: {
        type: "boolean",
        "x-volvel": hint({
          tab: "actions",
          group: "Deciding",
          control: "switch",
          label: "Go to the next one",
          help: "Open the next request once one is decided.",
          order: 5,
        }),
      },
    },
    additionalProperties: false,
  },
  defaults: {
    look: "rows",
    opens: "sheet",
    askWhy: "rejecting",
    approveLabel: "Approve",
    rejectLabel: "Reject",
    advance: true,
  },
  /** What each setting is, by its path, for the documentation. */
  words: {
    look: "How the approvals are drawn: as rows, as cards, or as a queue with the request open beside its list.",
    opens:
      "What a click on an approval opens: a side sheet, a modal, or nothing. A queue has the request open beside its list, so a click opens nothing.",
    empty: "What the widget says when nothing waits for a decision.",
    approveLabel: "What the button that approves says.",
    rejectLabel: "What the button that rejects says.",
    askWhy: "When the person is asked for a reason: never, when rejecting, or always.",
    confirm: "Ask the person to confirm before an approval is sent.",
    "fields.*.name": "The name of the field of the approval's detail.",
    "fields.*.label": "What the field is called.",
    "fields.*.hidden": "Keeps the field out of what is drawn.",
  },
  events: {},
  layout: { min: { w: 4, h: 5 }, default: { w: 8, h: 12 }, phone: "stack" },
});

export const CORE_WIDGETS = [
  table,
  list,
  detail,
  form,
  button,
  actions,
  approvals,
  stat,
  chart,
  pivot,
  goal,
  section,
  tabs,
  filter,
  text,
] as const;

/** A registry of the core pack, to add other packs to. */
export function coreRegistry(): WidgetRegistry {
  return new WidgetRegistry(CORE_WIDGETS);
}
