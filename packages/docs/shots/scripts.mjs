// The pictures of the area "scripts". Each entry is described at SHOTS in ../screenshots.mjs;
// its `setup` names a scene of e2e/scenes/scripts.ts (or "handbook", "visit-notes", "fernhill").
import { THEMES, TIMES, VIEW } from "./common.mjs";

// A script's last run is the day the scene was built, and the address an agent connects to holds
// the tenant's and the workspace's IDs.
const MASK = [
  ...TIMES,
  { role: "gridcell", hasText: "\\d+\\w ago" },
  { role: "gridcell", hasText: "\\d{4}-\\d\\d-\\d\\d" },
  { role: "code", hasText: "^http" },
  // The code editor's scrollbar and the marks beside it fade in and out with the pointer and the timing.
  ".monaco-editor .scrollbar, .monaco-editor .decorationsOverviewRuler",
];

const shot = (name, address, ready, extra = {}) => ({
  name,
  address,
  as: "admin",
  setup: "scripts-lab",
  themes: THEMES,
  viewport: VIEW,
  ready,
  steps: [],
  mask: MASK,
  ...extra,
});

export default [
  shot("console/scripts-list", "scripts", [{ role: "heading", level: 1, name: "Scripts" }], {
    // The list's description folds once the member's reading of it has loaded, and a page that
    // opens before that keeps it for the visit: the screen is left and come back to, then a row is chosen.
    steps: [
      { click: { role: "link", name: "Flows" } },
      { role: "heading", level: 1, name: "Flows" },
      { click: { role: "link", name: "Scripts" } },
      { role: "heading", level: 1, name: "Scripts" },
      // The list shows its folders first (#764): the row of greet is found by its link.
      { focus: "tr:has(a[href$='/scripts/greet']) td[data-cell$=':0']" },
      { press: "Enter" },
      { role: "button", name: "Open editor" },
    ],
  }),
  // The settings read as sentences, each opened in place with its pencil (#776).
  shot("console/script-settings-tab", "scripts/visit-summary?tab=settings", [
    { text: "How it runs" },
  ]),
  shot("console/script-editor", "scripts/edit/greet", [{ css: ".monaco-editor" }]),
  shot("console/scripts-test-pane", "scripts/edit/greet", [{ css: ".monaco-editor" }], {
    setup: "scripts-test",
    viewport: { width: 1440, height: 1000 },
    // When the test run ran, how long it took and its memory (#775) are its own each time.
    mask: [...MASK, `section[aria-label="The test run's result"] [data-detail]`],
    steps: [
      { focus: "input[name='/name']" },
      ...[..."Rowan"].map((key) => ({ press: key })),
      // Run draft is in the header too: the one in the Test tab is pressed (#775).
      {
        click: { role: "button", name: /^Run draft/ },
        within: { role: "region", name: "Test pane" },
      },
      {
        role: "region",
        name: "The test run's result",
        within: { role: "region", name: "Test pane" },
      },
      { css: "span.text-success", within: { role: "region", name: "Test pane" } },
    ],
  }),
  shot(
    "console/scripts-offer-done",
    "scripts?item=greet",
    [{ role: "button", name: "Open editor" }],
    {
      steps: [
        { click: { role: "button", name: "Offer to an agent…" } },
        { role: "dialog", name: "Offer to an agent" },
        { focus: "select[name='account']" },
        // The dialog's focus runs from the account to Cancel to Offer (it reads Continue once the
        // account has been offered the script, as it has in the second look): the third is pressed.
        { press: "Tab" },
        { press: "Tab" },
        { press: "Enter" },
        { text: "Copy the address" },
      ],
    },
  ),
];
