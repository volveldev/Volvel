---
"@volvel/sdk": minor
---

### For tenant developers

- **The test run's banner always appears.** After **Run a test**, the banner over the flow's
  canvas could stay away even though the run had finished, taking **Approve as me**, **Stop**,
  **Run again** and the run's result with it. It now stays up from the moment the test starts,
  saying "Reading the test run…" until the run's first state comes back. Panels that slide in
  elsewhere in the console (the help dock, the add-step list) had the same fault and are fixed
  with it. With reduced motion turned on, they appear and go without moving.
