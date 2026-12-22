---
"@volvel/sdk": patch
---

### For tenant developers

- **You can change a flow or a schedule directly after you deploy it.** Before, the editor refused the next change and said that someone else had saved it. This also happened with connections, variables, events, data sources and triggers, and after a change of a title in **Name and path**. Now the change becomes a new draft.
- **Text that you type during a deploy stays in the editor.** The editor saves it as a new draft when the deploy ends. Before, a model went back to the deployed SQL and your text was lost.
- **An editor does not deploy or replace a draft that you have not seen.** If someone else, or you in another tab, saved the draft after you opened it, the editor says so. You can then load that version. Before, the model editor could replace the other SQL without a message.
