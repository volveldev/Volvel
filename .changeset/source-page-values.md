---
"@volvel/sdk": patch
---

### For tenant developers

- **A very large or very small number from a data source is a number, not text.** Before, a script
  or a page got some values of a `double` column as text, such as `"1.2345678901234568e17"`. This
  happened with a MySQL source, and with a PostgreSQL source that only workers reach. A copy was
  always right.
- **The page of a MySQL source writes bytes as the other sources do.** The bytes of a `blob` or a
  `binary` column are now `\xab`. Before, they were `0xAB`.
