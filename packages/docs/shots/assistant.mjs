// The pictures of the area "assistant". Each entry is described at SHOTS in ../screenshots.mjs;
// its `setup` names a scene of e2e/scenes/assistant.ts (or "handbook", "visit-notes", "fernhill").
import { PHONE, THEMES, TIMES, VIEW } from "./common.mjs";

const MAYA = "fernhill:maya.brooks@fernhill.example";
const COMPOSER = { role: "textbox", name: "Message the assistant" };

const shot = (name, address, setup, ready, extra = {}) => ({
  name,
  address,
  as: MAYA,
  setup,
  themes: THEMES,
  viewport: VIEW,
  ready,
  steps: [],
  // When a thing was used or said is the day the pictures are taken.
  mask: [...TIMES, "text=/^\\d{4}-\\d\\d-\\d\\d$/"],
  ...extra,
});

/**
 * Asks the assistant a question as a person does: click the composer, type, press Enter. The click
 * is needed: each shot reloads its address, and a panel put back by a reload leaves the focus
 * where it is (#416), so the composer does not have it.
 */
const ask = (text) => [{ click: COMPOSER }, { type: text }, { press: "Enter" }];

export default [
  // The tenant admin's screen, with the assistant turned on and the scripted provider.
  shot(
    "console/assistant-settings",
    "assistant",
    "assistant-settings",
    [
      { role: "region", name: "Who can use it" },
      { role: "region", name: "Usage this month" },
    ],
    {
      // Tall, so that the usage and who can use it are on the picture.
      viewport: { width: 1440, height: 1250 },
      // What was used grows with every conversation the pictures and the tests start.
      mask: [...TIMES, "text=/tokens, with/", "text=/ sent · /"],
    },
  ),
  // Beside the work, with a change waiting for Do it or Don't. Nothing is pressed. The card ends
  // below the panel's fold, so its buttons are scrolled into view (#368).
  shot(
    "console/assistant-change",
    "flows/inventory/reorder?assistant=",
    "assistant-sandbox",
    [COMPOSER],
    {
      steps: [
        ...ask("Order more of the lowest line"),
        { role: "button", name: "Do it" },
        { role: "button", name: "Don't" },
        { scroll: { role: "button", name: "Don't" } },
      ],
    },
  ),
  // Setting up a data source (#379): the card with its password field. Fernhill's seed binds
  // old-records (#507), so the card changes its binding and keeps the stored password unless it
  // is replaced. Nothing is typed or pressed.
  shot("console/assistant-binding", "sources?assistant=", "assistant-sandbox", [COMPOSER], {
    steps: [
      ...ask("Connect the old records database"),
      { role: "button", name: "Replace the password" },
      { role: "button", name: "Do it" },
    ],
  }),
  // Auto on: the drafts it saved by itself, listed quietly with Undo, and its sum-up.
  shot(
    "console/assistant-auto",
    "flows/inventory/reorder?assistant=",
    "assistant-sandbox",
    [COMPOSER],
    {
      steps: [
        { click: { role: "switch", name: "Auto" } },
        ...ask("In Auto, draft the large orders flow"),
        {
          within: { role: "log", name: "Conversation" },
          text: "Auto did these 2 things by itself",
        },
      ],
    },
  ),
  // A link to the help in a reply, followed: the help, with the way back to the chat (#385).
  shot("console/assistant-help-link", "events?assistant=", "assistant-sandbox", [COMPOSER], {
    steps: [
      ...ask("Where is that in the help?"),
      { within: { role: "log", name: "Conversation" }, text: "Approvals are explained" },
      { click: { role: "link", name: "the Approvals page of the help" } },
      { role: "button", name: "Back to chat" },
    ],
  }),
  // Popped out (#387): a window over the page, which keeps its full width.
  shot(
    "console/assistant-window",
    "events?assistant=&panel=floating",
    "assistant-sandbox",
    [COMPOSER],
    {
      steps: [
        ...ask("Which stock is low?"),
        { within: { role: "log", name: "Conversation" }, text: "five stock lines" },
        { role: "button", name: "Dock the panel" },
      ],
    },
  ),
  // At a phone's width the assistant takes the whole screen.
  shot(
    "console/assistant-phone",
    "flows/inventory/reorder?assistant=",
    "assistant-sandbox",
    [COMPOSER],
    {
      viewport: PHONE,
      steps: [
        ...ask("How do approvals work?"),
        { within: { role: "log", name: "Conversation" }, text: "An approval step stops a flow" },
      ],
    },
  ),
];
