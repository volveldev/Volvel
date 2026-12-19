---
title: Report a vulnerability
description: "How to report a suspected vulnerability in Volvel privately, and what the security policy covers."
subjects: [security]
---

How to tell the project about a suspected vulnerability, and where the policy lives.

## How to report

Report a suspected vulnerability privately, and not in a public issue, with GitHub's private vulnerability reports on the project's repository. There is no email address for security reports. A report is answered within 3 working days.

Say what you found, how to reproduce it, and which version you tested.

## What happens to a report

A weakness that is confirmed gets a private security advisory on the repository. The fix is made in private, with a test that holds it, and the advisory is published when a release with the fix is out. Today an advisory is published without a CVE ID, because Volvel is not yet in production use.

## What is covered

The newest minor version gets fixes for security problems. Older minor versions do not: upgrade to the newest, which you can do from any earlier version. See [Versions, support and license](versions-and-support).

The policy, with what an instance protects, what it does not, and how Volvel is tested for security, is `SECURITY.md` in the repository. The same, in words for an operator, is in [What is protected, and a hardening checklist](../../explanation/running/security-hardening).

Related: [Versions, support and license](versions-and-support).
