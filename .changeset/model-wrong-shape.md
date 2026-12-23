---
"@volvel/sdk": patch
---

### For tenant developers

- **When a model has a wrong value, the refusal names the field and what it takes.** A build and a pull from Git also name the file. An example is a test without a `type`. Before, a pull from Git and an upload of a bundle stopped with an unexpected error.
- **A value with a wrong or missing `type` has one problem in the list.** The problem names the types that Volvel takes. Before, the list had the problems of each type.
