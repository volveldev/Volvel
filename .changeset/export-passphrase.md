---
"@volvel/sdk": patch
---

### For operators

- **The passphrase of an export now opens it, whatever characters it has.** Before, you could export a tenant with a passphrase in Cyrillic or Polish, for example, or with a space at the end. The import then refused the passphrase, in the console and on the command line. Now both take it. Exports that you made before open too. If you use the command line, upgrade the command line and the instance.
- **The API has a new header for the passphrase of an import.** The header `x-export-passphrase-encoded` carries the passphrase percent-encoded. The old header `x-export-passphrase` still works.
