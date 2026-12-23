---
"@volvel/sdk": patch
---

### For operators

- **A pipeline run that was not finished arrives as canceled when you import a tenant with
  history.** Before, the pipeline run stayed "running", and a model that waited for another model
  ran on the new instance by itself. Nobody could delete the tenant until someone canceled that
  run. The answer of an import now also has the number of canceled pipeline runs.
- **You can import a tenant that has dashboards of a removed member.** Before, Volvel refused the
  import with "It refers to something that does not exist, or is still referred to." Export files
  that you already have work too. If the removed member shared a dashboard, a tenant admin becomes
  its owner. The import leaves out the dashboards that the member did not share, because nobody
  else was able to open them.
