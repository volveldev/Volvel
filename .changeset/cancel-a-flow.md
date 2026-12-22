---
"@volvel/sdk": patch
---

### For operators

- **When you cancel a flow, its sub-flows stop too.** Before, a sub-flow that was between two steps at that moment could still start a script after you canceled the flow. Now a script that the sub-flow started at that moment is canceled with it. The same is true when a flow fails while its sub-flow runs.
- **A step shows how its script really ended.** Before, a script could finish at the moment you canceled its flow, and the step showed **Canceled**. **Retry from the failed step…** then ran that script a second time. Now the step shows **Succeeded**, and the retry does not run the script again.
- **When you cancel many runs at the same time, the cancel no longer fails with an error.** Before, if you canceled runs by age while their flows were ending, the console could show an internal error. Some of the runs were then not canceled.
