---
"@volvel/sdk": patch
---

### For tenant developers

- **An editor says what happened to a draft that is gone.** Someone else can deploy or delete a draft while you change it. The editor now says which of the two it was, and you can load what is deployed. Before, it always said that someone else had saved the draft.
- **You can select Try again when an editor cannot load.** This applies to flows, scripts, connectors, schedules, connections and the other settings with an editor. Before, the page showed only an error such as "Failed to fetch".
- **You can read the name of a saved query that is a draft.** In the **Saved queries** list, the mark "Draft, never deployed" now goes under a name that has no room beside it. Before, it hid the name.
- **Your own deploy is not called someone else's.** Sometimes a deploy takes so long that its answer does not arrive, and it ends later. Before, the next change was refused with "Someone else saved this", although nobody else did. Now the editor sees that the deploy was yours, and saves your change as a new draft.
- **A version that cannot be read no longer replaces your work.** This is about **Load their version** in the page editor and in **Queries**. If the connection fails, the editor says so and keeps what you wrote. Before, the page editor showed the published app and said nothing.
- **A pipeline says when it cannot read a draft.** Before, the pipeline's page and the lineage showed the deployed version of the model as if it was the draft.
