---
"@volvel/sdk": patch
---

### For operators

- **An import takes a table with many large rows.** Before, the import stopped with an internal server error when 500 rows together had more than about 256 MB. The files that you exported before come in too. An export and an import now also use less memory for such a table.
- **An import is no longer refused with "That already exists." because of an email domain.** This occurred when another tenant on the instance had proved the same domain. The domain now comes in unproved, as the documentation says. To use it for sign-in, prove it again.
