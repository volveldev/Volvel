---
"@volvel/sdk": minor
---

### For tenant developers

- **The flow editor can ask for what a workspace offers in one read.** `GET /workspaces/:w/flow-contracts` gives the scripts with their input and output schemas, the events (the workspace's own and Volvel's) with payload schemas, the flows with their manual start's input, the tables with columns, the core nodes that could be added, the connections by name, and the groups and roles an approval may name. Scripts and the rest that are only drafts are in it, marked `draft`.
- **A script's list says what it gives and what it reaches.** `GET /workspaces/:w/scripts` now returns each script's `output` schema, and in `uses` the events, connection groups and data sources it declares.
- **The events Volvel publishes are served with their schemas.** `GET /platform-events` lists each with its payload as a JSON Schema.
