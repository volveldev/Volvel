---
"@volvel/sdk": minor
---

### For operators

- **The console sends a strict content security policy.** A page of the console runs only the
  console's own scripts. The browser refuses any other script, `eval`, plugins and a `<base>`
  element. The browser reports what it refuses to the instance, and the instance writes each
  report to its log. If the console does not work in a browser and the log shows the policy as
  the cause, set `CONTENT_SECURITY_POLICY=report-only` for a short time. Then report the log
  entries as a problem in Volvel.
- **Every answer of the instance has the standard security headers.** They are
  `X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin`. The
  console's pages and the documentation also have `Cross-Origin-Opener-Policy: same-origin`. If
  `PUBLIC_URL` starts with `https:`, the instance's own addresses also send
  `Strict-Transport-Security`, so the browser uses only https for a year. Apps keep the headers
  they had.
