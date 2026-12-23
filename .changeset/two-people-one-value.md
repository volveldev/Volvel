---
"@volvel/sdk": patch
---

### For tenant developers

- **The console asks which value to keep when two people change the same value of a row.** Before, the last person to save replaced the other value, and nobody was told. Now the second person sees both values and selects **Keep theirs** or **Save mine**. If they close the question, nothing is saved and what they typed stays. This applies to the cells and the **Row** panel of a table and of a data source.
- **A program can change a row only if nobody else changed the same value.** Send `POST …/row-changes/<row id>/<table>` with the new values in `values` and the values that you read in `from`. If the row holds another value, the answer is 409 `row_changed` and nothing is saved. For a data source, the address is `…/source-row-changes/<table>/<key>/<source>`. The `PATCH` of a row works as before.
