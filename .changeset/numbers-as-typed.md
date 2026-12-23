---
"@volvel/sdk": patch
---

### For operators

- **A number with too many digits is not saved as another number.** Volvel keeps about 16 digits of a number. Before, `12345678901234567890.5` was saved as `12345678901234567000`, and nothing said so. Now the field says that the number has too many digits, and your text stays there. This is the same in a form, in the details of a record and in the rows of a table. A money field now says it too.

### For tenant developers

- **`Form` and `SchemaForm` of `@volvel/ui` do not send a number that has too many digits.** The field says why, as it does for half a number.
