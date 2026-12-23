---
"@volvel/sdk": patch
---

### For operators

- **A trial instance on Compose can keep its mail in a folder.** Start it with the second file
  `deploy/compose/compose.captured-mail.yaml`, and name the folder in `MAIL_DIR`. The instance then
  writes each mail to a file and sends none. The deploy tutorial needs this. Do not use it for an
  instance that people use, because the files hold one-time links. "Set up mail" has the steps.
