---
"@volvel/sdk": patch
---

### For operators

- **A retry does not run the items of a finished For each again.** This happened when you canceled a flow, or when another step failed, just after the last item of a **For each** ended. The step showed **Canceled**, and a retry from the failed step ran every item a second time. Now the step shows how its items ended, and the retry keeps their results. If an item was still running, the step is canceled as before, and a retry runs all of its items.
