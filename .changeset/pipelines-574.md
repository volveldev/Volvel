---
"@volvel/sdk": minor
---

### For tenant developers

- **An extract whose data source is not set up deploys to a dev workspace, with a warning.** As a
  code model's connection that is not set up, it is said in the deploy review and by `volvel
  deploy`: `the data source "old-records" is not set up in this workspace: a worker has nothing to
  read. Set up its connection under Data, Data sources`. Before, the deploy was refused, so a
  repository with an extract could not be deployed to a workspace without its source.
- **Until the source is set up, nothing runs on rows the extract never read.** Where no worker has
  read its table yet, the extract and the models that read it are deployed without their tables,
  and the review says so on each. A run of the extract fails, saying to set up the source; a model
  that reads it, directly or through other models, is Blocked, naming the extract and the source.
  The pipeline graph marks the source's card "Not set up here", and the extract's drawer and its
  editor say what that means. Set the source up, then deploy again to make the tables.
- **Production still refuses it.** A deploy to a production workspace, and every promotion, is
  refused while the source is not set up there, in the same words.
