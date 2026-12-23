---
"@volvel/sdk": patch
---

### For tenant developers

- **A renamed app keeps its own hostname.** This is for an app that you rename to the path of a
  deleted app that still has a hostname. Both hostnames now open the renamed app. Before, the
  deploy deleted the hostname of the renamed app and did not say so. If a hostname is missing after
  such a rename, add it again in **Domains** and prove it again.
- **A rename keeps more of what the workspace knows.** The calls that a webhook refused stay in its
  list, and so do the changes found in a data source that break an extract. Before, a rename to the
  path of a deleted resource deleted some of them.
