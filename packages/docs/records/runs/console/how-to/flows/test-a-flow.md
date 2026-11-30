# Run log: console/how-to/flows/test-a-flow (0.8)

- Instance `http://localhost:8271`, a throwaway instance on its own database, seeded by `examples/fernhill/setup/setup.mjs` from the branch `docs/flows-0-8` (main at `339944c6` plus this issue's changes), 2026-11-30. Playwright, Chromium.
- Maya Brooks, Fernhill Sandbox, flow `inventory/reorder`. Runs at 1440 x 900 light and dark, 768 x 1024 light, 390 x 844 dark.
- This log replaces the phase 31 log.

## Seen

1. **Test**: panel "Test the draft", "Runs inventory/reorder as it is saved now, as a test run in this workspace. Nothing is deployed."
2. **Start from**: `low (event)` and `by_hand (manual)`, "The input is what that trigger would receive." Chose `low (event)`.
3. **Use a sample**: "Amoxicillin low" (seeded by setup.mjs) filled the form with the stock line, `northside`, `MED-AMOX`, on hand 3, quantity 24.
4. **Build with all drafts** left off.
5. **Run a test**: banner "The test run is waiting at approve, started by low with the sample “Amoxicillin low”"; `low`, `quote` Succeeded; `by_hand` "Not reached", dashed; address has `?run=`.
6. **Approve as me**: dialog "Approve “Approve a stock order” as yourself?", "This is a test run of your draft. The run records that you decided it, from a test.", **Note (optional)**. After it: "The test run succeeded in 11.0 s".
7. `place` chosen: "Succeeded · 296 ms · this run"; **It got** `line`, `total` 35520, `quantity` 24; **It gave** `number` "PO-…", `supplier_ref`; **Log** with one line "Order placed".
8. Reload: the banner and the run came back. **Run from this step again** on `place`: a new run "succeeded in 277 ms", from the sample.
9. **Save as a sample**: dialog "Save as a sample", "Keeps what low was given in this test run, so the suggestions and previews can use it.", **Name**, **Save the sample**.
10. "The flow changed since this test." and **Stop** were not exercised in this run; their words are from `RunBanner.tsx`.

## What the page got wrong, and was corrected

- The phase 31 page described **Last test** and **Test from <step>**; both are gone. Rewritten to the banner, **It got** / **It gave**, **Run from this step again** and samples.
- At 390 px after a reload, **Run from this step again** was not reached by the script (the inspector is below the canvas and the test panel); left to issue #159 (phone width).

## Findings for the owner (in the pull request)

- After saving a second sample with the same input, a later run from "Amoxicillin low" was named in the banner as started "with the sample “From a test 1440-light”": the banner names a sample by its input, so two samples with one input are confused.
- At 768 px the test panel's form overlaps the inspector, and the flow's path is drawn over the form's top edge.
