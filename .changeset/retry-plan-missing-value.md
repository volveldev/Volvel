---
"@volvel/sdk": patch
---

### For tenant developers

- **The question before a retry says when a large value of a kept step is gone.** A retry from the failed step is refused then, and a retry from the start runs every step again. Before, the question listed the step as kept, and only the refusal said it. `GET …/flow-runs/<id>/retry-plan` names these steps in `missing`.
