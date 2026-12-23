---
"@volvel/sdk": patch
---

### For operators

- **A flow that Volvel gives up on tells you that it failed.** If Volvel cannot continue a flow, it stops the flow after three tries. This can happen when the file storage is away. Before, no failure alert went out, and the other scripts of the flow continued to run. Now you get the failure alert of the workspace, and those scripts and sub-flows are canceled. Flows and scripts that start when a flow run finishes now start too.
- **Only the item that failed shows as Failed.** When one item of a **For each** fails, Volvel stops its other items. Before, those items showed **Failed** too. Now they show **Canceled**, so you can find the item that broke.
