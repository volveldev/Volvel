# Run log: console/how-to/flows/fix-a-flow-the-editor-marks

- Instance `http://localhost:8271`, a throwaway instance on its own database, seeded by `examples/fernhill/setup/setup.mjs` from the branch `docs/flows-0-8` (main at `339944c6` plus this issue's changes), 2026-11-30. Playwright, Chromium.
- Maya Brooks, Fernhill Sandbox, flow `inventory/reorder`, step `place`, 1440 x 900 light. `place` has one box for each input (`line`, `quantity`, `total`, a "whole number"). A first run, before this branch wrote the seed field by field, made the same mistake in the one-expression input and saw the same messages.

## Seen

1. `place` chosen; its **Input** headed "What inventory/place-order takes", "From the script's input types"; the value of `total` changed to `quote.price`.
2. The word `price` has a red wavy underline. Hover: `quote returns unit_price, total, amount, needs_approval and lead_days; it has no "price"`. No fix offered in the hover or as a button.
3. :kbd[Esc]: the field reads `quote · price` with the message under it in red; the header shows "1 problem to fix"; the step `place` has a triangle with 1.
4. Field reopened, deleted back to `quote.`: the list offered `amount` text, `lead_days` number, `needs_approval` true or false, `total` number, `unit_price` number (and functions such as `size`).
5. `total` is first in the list (the field is `total`); :kbd[Enter], :kbd[Enter]: `quote · total`, "Gives 35520" from the last test run; the header count went; **Problems** "Nothing to fix."
6. Empty canvas pressed: **This flow**, **What each start sends** with `line`, `clinic`, `sku`, `item`, `on_hand`, `quantity`, each sent by `low` and `by_hand`; "Later steps can rely on a field only if every start sends it."
7. **Discard draft**, **Discard**: back to the Flows list, the flow as deployed.

## Not run

The amber warning (Fernhill's reorder has no optional read; shown in the unit tests of the checker), the deploy refusal (run under draw-and-deploy-a-flow), 768 and 390 px.
