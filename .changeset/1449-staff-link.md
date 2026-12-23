---
"@volvel/sdk": patch
---

### For operators

- **A password link that you pass on works fully on an instance that sends no mail.** Someone can sign up while the instance sends mail, and not use the mailed link. If the instance then stops sending mail, make them a password link. Before, that link let them in once, and later sign-ins were refused. Now they can sign in every time. Their address stays **Not proved**.
