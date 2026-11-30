---
"@volvel/sdk": minor
---

### For tenant developers

- **A deploy or a test run that is refused for a type error in a flow lists it in the builder, where you fix it.** Deploying from the builder says "Not deployed: 2 type errors" with a link to the first. A test run says it did not start, and why. Each error is under This flow, Problems and in the header's count, names the step and the field with what the step gives, and choosing it opens the step and puts the cursor in the field. An error the builder already shows is not listed twice, and one in another flow says which flow, with a link to it. The list clears when you change the flow, and is made again by the next deploy or test.
- A refusal of a flow's type error now also carries `flow`, `node`, `field`, `range` and `sentence` on each entry of `errors`, beside `path` and `message`, which are unchanged.
