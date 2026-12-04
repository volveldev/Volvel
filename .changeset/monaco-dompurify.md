---
"@volvel/sdk": patch
---

### For operators

- **The console's code editor uses a DOMPurify with the latest security fixes.** The editor cleans
  the HTML it shows (hovers, suggestions, messages) with DOMPurify 3.5.0, the version the console
  already uses for diagrams, which fixes advisories GHSA-qm7q-q8h9-jg8q and GHSA-hrxw-jjj6-2g2j.
  The editor's own release still carried 3.4.17. Nothing to do beyond upgrading.
