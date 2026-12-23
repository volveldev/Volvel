---
"@volvel/sdk": patch
---

### For operators

- **Stop all old replicas before the first replica of 0.15.0 starts.** Stop the worker host with them.
  An old replica does not know what a new one writes down about its work, so both can do the same
  work. The page "Upgrade an instance" has the commands for Docker Compose and Fly.io. Standalone
  workers can go on. Upgrade them soon after the instance, because some fixes of a release are in the
  worker.
