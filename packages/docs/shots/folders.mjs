// The pictures of the area "folders" (decision 0031). Each entry is described at SHOTS in
// ../screenshots.mjs. They are Fernhill's Sandbox as the seed leaves it (examples/fernhill/setup/
// setup.mjs): every folder of examples/fernhill/platform with its folder.yaml, and `inventory`
// holding a flow, an event, a schedule, a variable and six scripts that src/scripts.ts defines.
// The scene is the built-in "fernhill" (Sandbox), and nothing is changed: a menu or a dialog is
// opened, and nothing in it is saved.
import { THEMES, TIMES, VIEW } from "./common.mjs";

const MAYA = "fernhill:maya.brooks@fernhill.example";

/** When a resource last changed, as the folder page says it: the day the scene was built. */
const CHANGED = { role: "cell", hasText: "ago$|^just now" };

const shot = (name, address, ready, extra = {}) => ({
  name,
  address,
  as: MAYA,
  setup: "fernhill",
  themes: THEMES,
  viewport: VIEW,
  ready,
  steps: [],
  mask: [...TIMES, CHANGED],
  ...extra,
});

export default [
  // The folder page (#766): Inventory's heading, then its items in one group for each kind.
  shot("console/folder-page", "resources/f/inventory", [
    { role: "heading", level: 1, name: "Inventory" },
    { text: "Its folder.yaml is kept in the repository" },
    { text: "inventory/check" },
  ]),
  // A kind's screen in the workspace's folders (#764): Flows, each folder a row that opens in
  // place, with the folder actions of Inventory's ⋯ open (#766).
  shot("console/folder-tree", "flows", [{ text: "Prices and places an order for low stock" }], {
    steps: [
      { click: { role: "button", name: "Actions for the folder inventory" } },
      { text: "Delete folder…" },
    ],
  }),
  // The review of a folder's move (#765), before anything is saved: Move or rename… on Inventory's ⋯,
  // the new name typed, and the review scrolled to what the repository's code must say.
  shot(
    "console/folder-move-review",
    "resources/f/inventory",
    [{ role: "heading", level: 1, name: "Inventory" }],
    {
      viewport: { width: 1440, height: 1000 },
      steps: [
        { click: { role: "button", name: "Actions for the folder inventory" } },
        { click: { role: "menuitem", name: "Move or rename…" } },
        { role: "dialog", name: "Move or rename inventory" },
        { focus: 'input[name="move-folder-name"]' },
        { press: "ControlOrMeta+a" },
        { type: "stock" },
        { role: "heading", name: "Change the repository's code" },
        { scroll: { role: "heading", name: "Change the repository's code" } },
      ],
    },
  ),
];
