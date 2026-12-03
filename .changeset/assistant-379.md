---
"@volvel/sdk": patch
---

### For tenant developers

- **The assistant sets up a data source or a connection.** Tell it where the database or service is, in the workspace you have open. It shows a card with a field for the password, token or key, and you type it there: it goes from your browser to the instance, sealed, and never to the assistant. The card waits for **Do it** in **Auto** too. In a dev workspace it also saves a draft of the data source or connection; in production it only binds. Afterwards a data source is checked and a connection is tested, and the card says what was found. It needs `data_source:write` or `connection:write`, and the audit log says it was done via the AI assistant, without the password.
- **The message box warns before it sends a password or key.** If what you wrote looks like one, it is not sent: a warning offers **Remove it** or **Send anyway**.
