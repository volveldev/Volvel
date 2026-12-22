---
"@volvel/sdk": patch
---

### For operators

- **When you cancel a flow, its sub-flows stop too.** Before, a sub-flow sometimes started one more script after you canceled the flow. That script then ran to its end. Now it is canceled with the flow. The same is true when a flow fails while its sub-flow runs.
- **A step of a canceled flow shows how its script ended.** Before, if a script finished at the moment you canceled its flow, the step showed **Canceled**. A retry from the failed step then ran the script a second time. Now the step shows **Succeeded**, and the retry does not run the script again.
- **Cancel by age works while flows end.** Before, the console sometimes showed an error, and some runs were not canceled.
