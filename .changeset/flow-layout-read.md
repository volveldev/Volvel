---
"@volvel/sdk": patch
---

### For tenant developers

- **The flow editor says when it cannot read a flow's newer positions, instead of showing the old ones.** When you open a flow that is not a draft, the editor reads where its steps were last arranged on the page. Before, a failed read opened the editor with the older positions from the flow's body, with no notice. Saving then wrote the older positions over the newer arrangement. Now a failed read is shown, and the editor does not open with the old positions.
