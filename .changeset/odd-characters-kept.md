---
"@volvel/sdk": patch
---

### For tenant developers

- **A run keeps its error and its log lines when they contain a null character or half of a character.** Such characters come from binary data, or from a text that a script cut in the middle of an emoji. Before, the run stayed "running" for about two minutes. It then failed with "The run timed out, or its worker stopped responding". One such log line also lost the lines sent with it. Volvel now removes the null character, and shows "�" in place of half of a character. This also applies to what a connection test, a data source or a sign-in provider answers.
- **A null character in a request gets the answer 400, not 500.** The message names the query parameter, or the field of the body, that contains it.
