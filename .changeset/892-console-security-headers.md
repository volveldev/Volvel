---
"@volvel/sdk": minor
---

### For operators

- **The browser now runs only the console's own scripts on a console page.** The console sends a
  strict content security policy. The browser refuses any other script, `eval`, plugins and a
  `<base>` element. It reports each refusal to the instance, and the instance writes the report to
  its log.
- **If the policy stops the console from working in a browser, you can relax it for a short time.**
  First, look in the log. If the log shows the policy as the cause, set
  `CONTENT_SECURITY_POLICY=report-only`, and report the log entries to Volvel as a problem.
- **Every answer from the instance now has the standard security headers.** These are
  `X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin`. The
  console's pages and the documentation also send `Cross-Origin-Opener-Policy: same-origin`. Apps
  keep the headers that they had.
- **An instance whose `PUBLIC_URL` starts with `https:` tells the browser to use only https for a
  year.** The instance's own addresses send `Strict-Transport-Security`.
