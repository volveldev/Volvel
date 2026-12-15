// The pictures of the area "extensions". Each entry is described at SHOTS in ../screenshots.mjs;
// its `setup` names a scene of e2e/scenes/extensions.ts (or "handbook", "visit-notes", "fernhill").
import { THEMES, TIMES, VIEW } from "./common.mjs";

export default [
  {
    name: "console/extensions-list",
    address: "extensions",
    as: "admin",
    setup: "extensions-list",
    themes: THEMES,
    viewport: VIEW,
    ready: [
      { role: "button", name: "New connector" },
      // The shared folder list (#860): each extension a row in its folder, by its own name.
      { text: "A shop's API" },
      { text: "Checks a payment's signature" },
    ],
    steps: [],
    mask: TIMES,
  },
  {
    name: "console/extensions-editor",
    address: "extensions/connector/new",
    as: "admin",
    setup: "handbook",
    themes: THEMES,
    // The code at full height, and beside it the Settings tab, which a new connector opens on
    // (#775, #776). The tab is pressed: the editor keeps the last tab a person opened.
    viewport: VIEW,
    ready: [{ css: ".monaco-editor" }, { role: "tab", name: "Problems" }],
    steps: [{ click: { role: "tab", name: "Settings" } }, { text: "Not described yet." }],
    mask: TIMES,
  },
  {
    name: "self-host/extensions-component-kit",
    address: "/instance/kit",
    as: "admin",
    setup: "handbook",
    themes: THEMES,
    viewport: VIEW,
    ready: [{ role: "heading", name: "Component kit" }],
    steps: [],
    mask: TIMES,
  },
];
