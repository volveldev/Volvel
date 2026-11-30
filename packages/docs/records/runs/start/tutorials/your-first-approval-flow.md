# Run log: start/tutorials/your-first-approval-flow (0.8)

- Instance `http://localhost:8271`, a throwaway instance on its own database, seeded by `examples/fernhill/setup/setup.mjs` from the branch `docs/flows-0-8` (main at `339944c6` plus this issue's changes), 2026-11-30. Playwright, Chromium.
- Maya Brooks and Rowan Ellis in two browser contexts, Fernhill Sandbox, 1440 x 900, light. Flow path `tut-approve`. Earlier explorations used `tut-b` to `tut-d`.
- This log replaces the phase 31 log: the editor was redesigned for 0.8 (issue #161).

## Seen, in the page's order

1. Build > Flows > **New flow**: header "New flow", "Draft", **Top to bottom** (pressed), **Left to right**, **Tidy up**, **Test**, **Save draft**; **Path** and **Start from**.
2. Path `tut-approve`, **Decide, then answer**: `start` (Manual), `size` (Branch, ports **large** and **otherwise**), `large` and `small` (Set values), drawn top to bottom.
3. Click `large` on the canvas: the panel shows its name and "Set values step".
4. :kbd[A]: the picker says "Goes after large.", groups YOUR SCRIPTS, FLOW, LOGIC, STARTS. Typed `Approval`, :kbd[Enter]: `approve` under `large`, connected, ports **approved**, **refused**, **gave up**; panel "Approval step"; title defaults to `Approve`.
5. Title set to `Approve a large amount` ("22 of 200"). **Field** adds "Field 1"; Label `Amount`; **Value** clicked; typed `trigger.am` a key at a time: the suggestion list showed `amount` "number"; :kbd[Enter], :kbd[Enter]: the row reads `trigger · amount`, "Gives a number.", and **The approver sees** lists **Amount** "a number".
6. **Groups**: option `practice-managers`; :kbd[Esc]. The line reads "Only a member of one of these groups, or someone with one of these roles, who also holds the approval permission." **Gives up after (optional)** empty: "Never: it waits as long as it takes." **Listed in**: This workspace.
7. **Where each goes**: **Approved goes to** "End of flow", **Refused goes to** "Fail the run"; no **Gave up goes to** without a time limit.
8. **Save draft**: address `…/flows/edit/tut-approve?step=approve`, status "Draft saved just now".
9. **Test**: panel "Test the draft", field **Amount** (required), `250`, **Run a test**. Banner: "The test run is waiting at approve, started by start with the input you gave", **Open the run**, **Approve as me**, **Refuse as me**, **Stop**. The address gains `?run=`.
10. Rowan, **Operate** > **Approvals**, Waiting for you: row "Approve a large amount", "Amount: 250", "tut-approve · Sandbox", "the Practice managers group", **Approve**, **Reject**.
11. **Approve**: dialog "Approve “Approve a large amount”?" with **Note (optional)**; note typed, **Approve**.
12. Maya: banner "The test run succeeded in 18.1 s". `approve` chosen: "Went on by approved.", **It gave** `comment` "Fine for a practice manager.", `outcome` "approved", `approved` true, `decided_by` (3 fields).
- The refusal paragraph: **Run again** in the banner opened the panel with the input empty ("This is required."); `250` typed again, **Run again**; **Refuse as me**: dialog "Refuse “Approve a large amount” as yourself?", **Why is it refused?**; after it, "The test run failed at approve … The step \"approve\" failed: Rejected: Too much this month." and `approve` "Went on by refused."

## What the page got wrong, and what was corrected

- Typing the value a key at a time first turned the whole detail into **Detail to show** at `trigger.`, and the box being typed in went away: a map with `'Amount': trigger.` does not parse. The console is fixed in this branch (`apps/console/src/screens/FlowApproval.tsx`, the rows stay rows while a value is half typed; test in `FlowInspectorFields.test.tsx`), and the run above was made after the fix.
- After a reload, **Run again** in the banner opens the panel with the input empty, so the page says to type `250` again.

## Not run

768 and 390 px for this page (the editor at those widths was walked for the flow-editor page); mail to approvers.
