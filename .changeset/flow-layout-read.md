---
"@volvel/sdk": patch
---

### For tenant developers

- **The flow editor does not show old step positions as if they were the newest.** When the editor cannot read where the steps were last arranged, it now shows the error and does not open the flow. Before, it showed the older positions, and a save put them over the newer ones. If you do not have permission to read the flow's page, the editor opens and tells you which positions it shows. A renamed flow that you open by its old address shows its newest positions.
