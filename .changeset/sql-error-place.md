---
"@volvel/sdk": patch
---

### For tenant developers

- **A syntax error in SQL shows its right place.** The line and column are now those of the first word or sign that Postgres does not accept. Before, the place was one character too early. An error at the start of a line showed on the line before it. An error in the first word showed no place. This applies to queries and models, in the console, the CLI and the API.
