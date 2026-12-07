// The pictures of the area "pipelines". Each entry is described at SHOTS in ../screenshots.mjs.
// They are Fernhill's Sandbox as the seed leaves it, with the pipeline of
// examples/fernhill/platform/revenue deployed and run once: the scene is the built-in "fernhill"
// (Sandbox), nothing is added or changed, and nothing is pressed.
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

export default [
  shot("console/pipelines-list", "pipelines", [{ role: "link", name: "revenue" }], {
    mask: [...TIMES, AGO],
  }),
  shot("console/pipeline-graph", "pipelines/graph?folder=revenue", [
    { role: "heading", name: "Pipeline revenue" },
    { text: "revenue/clinic_summary" },
  ]),
  shot(
    "console/pipelines-model-editor",
    "pipelines/edit/revenue/daily_by_clinic",
    [{ text: "Passes the checks a deploy runs." }],
    {
      // The time of the last run, in the status part of the panel.
      mask: [...TIMES, "dl > div:has(dt:has-text('Last run'))"],
    },
  ),
  // The extract of the old records (examples/fernhill/platform/vetbase/visits.model.yaml): the
  // seed binds old-records and deploys it, so its columns are those a worker read at the deploy.
  shot(
    "console/pipelines-extract-editor",
    "pipelines/edit/vetbase/visits",
    [{ within: { role: "region", name: "Its columns from the source" }, text: "visit_no" }],
    { mask: [...TIMES, "dl > div:has(dt:has-text('Last run'))"] },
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
  // The backfill sheet from the table's page, on Last month (the clock's February 2026): what it
  // would run, as the instance's check answers it. Nothing is started.
  shot(
    "console/backfill-sheet",
    "tables/vetbase/daily_visits",
    [{ role: "button", name: "Backfill…" }],
    {
      steps: [
        { click: { role: "button", name: "Backfill…" } },
        { click: { role: "button", name: "Last month" } },
        { role: "button", name: /^Backfill \d+ slices?$/ },
      ],
      // The connection's state is under the sheet, which covers it: masked, its box would be
      // drawn over the sheet's title.
      mask: TIMES.filter((one) => one !== "[data-volatile]"),
    },
  ),
  shot("console/derived-table", "tables/revenue/clinic_summary", [
    { within: { role: "grid", name: "Rows of revenue/clinic_summary" }, text: "northside" },
  ]),
];
