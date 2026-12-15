// The pictures of the area "pipelines". Each entry is described at SHOTS in ../screenshots.mjs.
// They are Fernhill's Sandbox as the seed leaves it (examples/fernhill/setup/setup.mjs): the
// pipelines of examples/fernhill/platform deployed and run once, each with its folder.yaml, revenue
// with its sub-pipeline revenue/forecast, and supplies taken over in the console. The scene is the built-in "fernhill" (Sandbox), and nothing
// is changed: a popover or a dialog is opened, and nothing in it is saved or started.
import { THEMES, TIMES, VIEW } from "./common.mjs";

const MAYA = "fernhill:maya.brooks@fernhill.example";

// When a pipeline last ran, as the list says it (how long ago, or a date): the day the pictures
// are taken, not a fact of the screen.
const AGO = {
  role: "gridcell",
  hasText:
    "ago$|^just now|^in \\d|^\\d{4}-\\d\\d-\\d\\d$|\\d{4}, \\d+:\\d\\d\\s[AP]M|^[A-Z][a-z]{2} \\d",
};

const shot = (name, address, ready, extra = {}) => ({
  name,
  address,
  as: MAYA,
  setup: "fernhill",
  themes: THEMES,
  viewport: VIEW,
  ready,
  steps: [],
  mask: TIMES,
  ...extra,
});

/** Revenue's daily model, which boards 10 to 14 of the redesign draw (#686). */
const DAILY = "pipelines/edit/revenue/daily_by_clinic";
/** The time of the last run, in the status part of the rail (#679). */
const RAIL = [...TIMES, "[data-rail-status]"];

export default [
  // The list on the shared folder list (#872): revenue open in place, with its sub-pipeline
  // Forecast as a folder in it (#764), then its models.
  shot("console/pipelines-list", "pipelines?view=list", [
    { role: "button", name: "Revenue, folder, 4 models" },
    { text: "clinic_summary" },
    { role: "button", name: "Forecast, folder, 1 model" },
  ]),
  // Lineage: a lane for each pipeline, with the tables they read (#677).
  shot("console/pipelines-lineage", "pipelines?view=lineage", [
    { role: "heading", level: 1, name: "Pipelines" },
    { text: "Adds up each clinic's invoices" },
  ]),
  // A pipeline's page (#676): revenue's models in run order, between what they read and what
  // reads them. Its title is its folder.yaml's, Revenue, with its path beside it (#767).
  shot("console/pipeline-page", "pipelines/p/revenue", [
    { role: "heading", level: 1, name: "Revenue" },
    { text: "revenue/clinic_summary" },
  ]),
  // The same page with its sub-pipeline Forecast opened in place (#763): its model in a dashed
  // frame, then the parent's outlook, which reads it. Tall, so the frame and the outlook show.
  shot(
    "console/pipeline-sub-pipeline",
    "pipelines/p/revenue?open=revenue%2Fforecast",
    [
      { role: "heading", level: 1, name: "Revenue" },
      { text: "revenue/forecast/next_month" },
      { text: "revenue/outlook" },
    ],
    { viewport: { width: 1440, height: 1400 } },
  ),
  // The model editor (#679): the SQL, its rows and the rail's sentences. Revenue is kept in the
  // repository, so the thin read-only bar is over the SQL.
  shot("console/pipelines-model-editor", DAILY, [{ text: "Checks pass" }], { mask: RAIL }),
  // How it updates (#680), opened from the rail.
  shot("console/model-how-it-updates", DAILY, [{ text: "Checks pass" }], {
    steps: [
      { click: { role: "button", name: "See how it updates" } },
      { role: "dialog", name: "How each run updates its table" },
    ],
    mask: RAIL,
  }),
  // When it runs (#681): two schedules, the next runs, and stale after.
  shot("console/model-when-it-runs", DAILY, [{ text: "Checks pass" }], {
    steps: [
      { click: { role: "button", name: "See when it runs" } },
      { role: "dialog", name: "When it runs" },
    ],
    mask: RAIL,
  }),
  // The tabs under the SQL, each opened by its address (#682, #683, #684).
  shot("console/model-columns", `${DAILY}?tab=columns`, [{ role: "table", name: "Its columns" }], {
    mask: RAIL,
  }),
  shot("console/model-tests", `${DAILY}?tab=tests`, [{ text: "paid_not_over_billed" }], {
    mask: RAIL,
  }),
  shot("console/model-access", `${DAILY}?tab=access`, [{ text: "A reader sees a row when its" }], {
    mask: RAIL,
  }),
  // New model (#678): the kind cards, over the page of supplies, which is kept in the console. The
  // page is headed by the folder's title (#768).
  shot("console/model-new", "pipelines/p/supplies", [{ role: "heading", name: "Supplies" }], {
    steps: [
      { click: { role: "button", name: /^Model$/ } },
      { role: "dialog", name: "New model in supplies" },
    ],
  }),
  // The extract of the old records (examples/fernhill/platform/vetbase/visits.model.yaml): the
  // seed binds old-records and deploys it, so its columns are those a worker read at the deploy.
  // The columns are under the source and the table, in the pane over the tabs: the window is
  // tall, and the pane is made as tall as it goes to show the first of them.
  shot(
    "console/pipelines-extract-editor",
    "pipelines/edit/vetbase/visits",
    [{ within: { role: "region", name: "Its columns from the source" }, text: "visit_no" }],
    {
      viewport: { width: 1440, height: 1150 },
      steps: [
        { focus: '[role="separator"][aria-label="Resize the SQL and the rows"]' },
        { press: "End" },
        // A click on a heading takes the focus off the separator, with no ring.
        { click: { role: "heading", name: /^Table$/ } },
      ],
      mask: RAIL,
    },
  ),
  // VetBase's visits by day, partitioned by month: the seed's first run wrote every month, and
  // its backfill May 2023 again, so the page of July 2021 to June 2023 is Succeeded throughout.
  // The address keeps the page.
  shot(
    "console/derived-table-partitions",
    "tables/vetbase/daily_visits?view=partitions&through=2023-06",
    [{ role: "grid", name: "Partitions of vetbase/daily_visits" }],
    { mask: [...TIMES, AGO] },
  ),
  // Backfill (#685): the months of VetBase's daily visits, in UTC, with May 2023 picked and its
  // numbered plan, as the instance's check answers it. Nothing is started.
  shot(
    "console/backfill-months",
    "pipelines/edit/vetbase/daily_visits",
    [{ role: "button", name: "Backfill…" }],
    {
      steps: [
        { click: { role: "button", name: "Backfill…" } },
        { role: "grid", name: "The months of vetbase/daily_visits" },
        { click: { role: "gridcell", name: /^May 2023/ } },
        { role: "region", name: "What it will do" },
      ],
      mask: RAIL,
    },
  ),
  shot("console/derived-table", "tables/revenue/clinic_summary", [
    { within: { role: "grid", name: "Rows of revenue/clinic_summary" }, text: "northside" },
  ]),
];
