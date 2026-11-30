# Run log: console/how-to/flows/start-a-flow (0.8)

- Instance `http://localhost:8271`, a throwaway instance on its own database, seeded by `examples/fernhill/setup/setup.mjs` from the branch `docs/flows-0-8` (main at `339944c6` plus this issue's changes), 2026-11-30. Playwright, Chromium.
- Maya Brooks, Fernhill Sandbox, 1440 x 900 light, flow `howto/approve3`.
- This log replaces the phase 31 log.

## Seen

1. `start` chosen: "Trigger step", **How it starts** with the cards **By hand**, **Event**, **Schedule**, **Webhook**, **Form**; "Gives: The input the flow was started with."
2. **Start form**: "What it takes, field by field", "No fields: any object is accepted. …", **Add a field**, **Edit as JSON Schema**, "Preview · start howto/approve3".
3. **Add a field**: Field 1 with **Name of field 1**, **Label of field 1**, **Type of field 1** (Text, Number, Whole number, Yes or no, Date, Email, Pick from list), **Field 1 is required**, **About field 1**, **Shortest/Longest of field 1**, **Remove field**.
4. Empty canvas, **Add step**: under STARTS, **On an event**, **On a schedule**, **On a webhook**, **On a form**, and **By hand** marked "The flow already starts by hand."
5. **On an event**, **Event** `inventory/low`: **What the event carries** lists `event.payload.line`, `clinic`, `sku`, `item` (text), `on_hand`, `quantity` (number); **Only when (optional)** and **Tags for each run (optional)** with **Add a tag**.
6. **Save draft**: "Draft saved just now".

## Not run

The webhook's **What the body holds** and signature settings (their words are from `FlowStart.tsx` and `FlowSteps.tsx`), a deploy, a form's address.
