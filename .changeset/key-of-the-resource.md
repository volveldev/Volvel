---
"@volvel/sdk": patch
---

### For operators

- **This upgrade changes the tables of runs and flow runs, and takes longer when there are many.**
  In a test, 5 million runs took about one minute. No run can start or end in that time.

### For tenant developers

- **An idempotency key now belongs to the script or flow, not to its path.** Before, a new script at
  the old path of another script could get the other script's run as its answer, and did not run.
  Now it runs. This is also true for a script that you delete and make again.
- **A renamed script or flow still finds its first run.** This is now also true after another script
  or flow takes the old path.
