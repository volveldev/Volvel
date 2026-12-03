---
"@volvel/sdk": patch
---

### For operators

- **The console's code editor uses a DOMPurify with a security fix.** The editor cleans the HTML
  it shows (hovers, suggestions, messages) with DOMPurify 3.4.18, which fixes advisory
  GHSA-qm7q-q8h9-jg8q. The editor's own release still carried 3.4.17. Nothing to do beyond
  upgrading.
