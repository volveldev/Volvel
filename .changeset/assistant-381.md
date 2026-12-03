---
"@volvel/sdk": patch
---

### For tenant developers

- **The assistant can propose deleting a resource, or discarding a draft.** Ask it to delete a
  script, flow, table, app or other resource in a development workspace, and it saves a draft
  that deletes it: nothing is removed until someone deploys the drafts from the **Deploy**
  screen. It can also discard a draft, as the Deploy screen's **Discard** does. Both always wait
  on a card for you, in **Auto** too. The card names what in the workspace uses the resource,
  such as the flows that call a script or the dashboards that read a query, and says how to bring
  it back. It needs `resource:write`, never works in a production workspace, and does not delete
  a table's rows, connections, data sources, roles or bindings. The audit log says it was done
  via the AI assistant.
