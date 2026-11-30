# Run log: console/how-to/flows/ask-a-person-to-approve (0.8)

- Instance `http://localhost:8271`, a throwaway instance on its own database, seeded by `examples/fernhill/setup/setup.mjs` from the branch `docs/flows-0-8` (main at `339944c6` plus this issue's changes), 2026-11-30. Playwright, Chromium.
- Maya Brooks and Rowan Ellis, Fernhill Sandbox, 1440 x 900 light, flows `tut-approve` and `howto/approve3`.
- This log replaces the phase 31 log.

## Seen

1. Picker from a chosen step: `Approval`, :kbd[Enter]: `approve`, connected, ports **approved**, **refused**, **gave up**.
2-3. **What is being approved**; **Shows the approver** with **Field**, **Label**, **Value**; **The approver sees** preview with disabled **Approve** and **Refuse…** and "Preview".
4. **Who may decide**: **Groups**, **Roles**.
5. **Gives up after (optional)** empty: no **Gave up goes to**; set to 2 days: "Then the step takes the timed out way. Where that goes is chosen below." and **Gave up goes to** appears ("Fail the run").
6. **Listed in**: This workspace / This workspace and the tenant.
7. **Where each goes**: **Approved goes to** "End of flow", **Refused goes to** "Fail the run", **Gave up goes to** "Fail the run"; note "Once decided, the flow carries on by the step chosen for that outcome. An outcome with no step ends the flow: approved ends it well, refused and gave up end it as failed."; "It gives: outcome (text), approved (true or false), comment (any value), decided_by (any value), via (text, when there is one)."
8. **If it fails**: "Only a real failure comes here, …".
9. Test with **Approve as me** and **Refuse as me** (see the tutorial's log). Deciding on the Approvals screen as Rowan: **Approve**, **Reject**, dialogs as written.

## Not run

Deciding from the mail (unchanged from phase 31), a real timeout.
