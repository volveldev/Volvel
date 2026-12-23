---
"@volvel/sdk": patch
---

### For tenant developers

- **A retry on a new version runs every step after the failed one.** Before, the retry could leave out a step and still end as succeeded. This happened when the new version gave the failed step another name, had a new step after it, or had no error path any more for a failure that the first run handled. The question before the retry now names the steps as the new version has them. In the API, the list `again` of `GET …/flow-runs/<id>/retry-plan` has these names, and new steps too. **Run from this step again** in the flow editor had the same fault, and it is corrected too.
