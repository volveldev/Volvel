---
"@volvel/sdk": minor
---

### For operators

- **A 0 or an empty value in an API request does not clear a setting by accident.** Before, a request with a monthly cap of 0 for the assistant took the cap away. A request to keep events for 0 days put the default back, and older events were deleted. An empty key, credential or password deleted the saved one. Now the API refuses such a request with 400 and names the field. To clear a field, send `null`. If a script of yours sends `""` to clear a field, change it to send `null`. The console and the `volvel` command do not send such values, except `--pool ""`: use `--no-pool`.

### For tenant developers

- **Breaking: the API refuses a 0, an empty text or `false` that it took as `null` before.** This applies to a field that takes a value or `null`, when the value you send is not one that the field takes. Before, such a value cleared the field. The answer is now 400 and names the field, and nothing is changed. If your program sends `""` to clear a field, send `null`.
