---
"@volvel/sdk": patch
---

### For tenant developers

- **The assistant runs any script or flow with one tool.** It has `run` for scripts and `start`
  for flows, each given the path and the input, and `describe`, which says what a script or flow
  takes and whether you may run it. `list_resources` marks what you may run or start. An input
  that does not fit what the script or flow takes is refused before any card, with every problem
  said, so the assistant can correct it. Everything is still decided by path: the card names the
  script or flow and its inputs, a tenant admin's list of what Auto runs by itself still applies,
  the audit log and the run still say "via AI assistant", and a recently renamed path still
  reaches what it names now. The tool list no longer grows with the workspace: on Fernhill it is
  about 29% smaller, and the instructions and tools every step sends about 26% smaller. MCP still
  offers a tool for each script and flow.
