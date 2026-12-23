---
"@volvel/sdk": patch
---

### For tenant developers

- **`volvel build` and an upload refuse a null character, or half of a character, in any text of a resource.** The message names the resource and the field, for example `orders/limit (variable): /title has a null character, or half of a character. Remove it.` Such text comes from a program, or from a text that was cut in the middle of an emoji. Before, the upload was taken, and the deploy failed with "Internal Server Error". A bundle that you uploaded before and that has such a character in a title can still be deployed. Volvel then shows "�" in its place.
