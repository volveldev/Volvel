---
"@volvel/sdk": patch
---

### For tenant developers

- **Two deploys at the same time both take effect.** Before, the later deploy sometimes removed
  what the earlier one added. This happened with two deploys of drafts, with a deploy from the CLI or CI, and with a pull from Git. Now the later deploy
  starts from what the earlier one left.
- **A draft that you save during a deploy stays a draft.** Before, the deploy deleted it, and your
  last change was lost. Now the deploy uses the earlier save, and the newer one stays a draft. A draft
  that you delete during a deploy is not deployed.

### For operators

- **A deploy holds up other work less.** A run starts while a deploy runs, and a draft that you
  change is saved at once. Before, both waited until the deploy ended. To start a new draft, to
  rename or to delete still waits for the end of the deploy.
