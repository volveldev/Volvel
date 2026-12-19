---
"@volvel/sdk": patch
---

### For operators

- **SECURITY.md now describes the assistant and pipelines.** It says what the assistant sends to its
  model provider, and which changes wait for a person on a card. It says how the database keeps each
  workspace's rows to that workspace, and who writes the derived table of a model.
- **SECURITY.md now says how Volvel is tested for security.** It lists the checks that run on every
  pull request, and the tests for each of these controls. The security pages of the documentation
  say the same.
- **SECURITY.md says what happens to a security problem that Volvel finds to be real.** The problem
  gets a private security notice on GitHub. After a release with the fix is out, the notice is
  published. For now, it is published without a CVE ID.
