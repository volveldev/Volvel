---
"@volvel/sdk": patch
---

### For operators

- **A flow goes on after a decision, also when Volvel stops at that moment.** Before, a flow could stand still for good. This occurred when somebody decided an approval while another step of the flow still ran, and the control plane stopped before the flow moved on. Now Volvel finds such a flow when it starts again. Flows that stand still today for this reason go on by themselves after the update, so an old flow run can start its next step then.
