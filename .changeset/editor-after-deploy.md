---
"@volvel/sdk": patch
---

### For tenant developers

- **You can change a flow or a schedule directly after you deploy it.** Now the change becomes a new draft. Before, the editor refused it and said that someone else had saved the draft. Connections, variables, events, data sources and triggers had the same fault.
- **You can change a query, a script or a flow directly after you change its title in Name and path.** Before, the editor refused the next change here too.
- **Text that you type during a deploy stays in the editor.** The editor saves it as a new draft when the deploy ends. Before, a model went back to the deployed SQL and your text was lost.
- **Text that you type in a model directly after Name and path closes stays in the editor.** Before, the editor loaded the model again and your text was lost.
- **An editor looks for a newer draft directly before it deploys.** The draft can be from someone else, or from you in another tab. Then the editor deploys nothing, and you can load that version. Before, the model editor could replace the other SQL without a message.
- **If the connection breaks during a deploy, the editor finds out if the deploy went through.** Before, it refused the next change and said that someone else had saved the draft. Sometimes Volvel cannot find out. Then it says so and keeps your text, and you can select **Check again**.
