---
"@volvel/sdk": minor
---

### For tenant developers

- **The assistant now masks a secret wherever the console does.** The console and the assistant mask
  each value of 8 characters or more that the workspace holds: its secrets, connection credentials
  and data source passwords. They mask it in every run, step, flow run and log line.
- **A secret that passes from one step to the next is masked too.** A script that did not ask
  for the secret can get its value from a step before it and pass it on. The value is masked there
  too.
- **A secret is masked in other forms too.** These forms are a URL, base64, hex, upper case, and
  JSON inside JSON.
- **The assistant masks a tool's answer before the model provider gets it.** It masks the answer by
  the values of the workspace that the tool read, before it sends the answer and before it keeps it.
  It also masks what the model writes, by the values of each workspace that a tool read in the
  conversation. You see these masked, and they are kept masked.
- **What was masked stays masked, also after you lose access to a workspace.** In a conversation
  from before this release, the earlier messages are masked by the values of every workspace in the
  tenant.
- **A secret that is a JSON object is also masked by its fields.** An example is the key file of a
  Google Cloud service account. Each text field of 8 characters or more is masked wherever it shows,
  and each line of 32 characters or more in a field. Fields that are the same in all key files, such
  as `type` and `token_uri`, are not masked. Another field that is also a common word or address is
  masked in all text.
- **If Volvel cannot read the secret values, it shows nothing in clear.** Volvel masks with the
  values of the last read, as long as the secrets did not change since then. If they changed, the
  request fails with the code `busy`. Try again after some seconds.
- **If the assistant made a change but cannot show its answer, it says that it made the change.**
- **The settings of a connection, a connection group member or a data source now have a size
  limit.** Settings over 32 levels deep, or with over 10,000 values, get a 400.
- **What you type is not masked.** The assistant shows it to you as you typed it, and sends it to
  the model provider as you typed it.
- **The assistant does not write `[redacted]` over a value.** It refuses a change that puts
  `[redacted]` in place of a value that it saw masked, and says why. Change that part in the editor.
- **Do it refuses a change whose input held a value that the assistant masked.** Text `[redacted]`
  that you or the model wrote goes through as written.
- **A tenant export masks the conversations with the assistant.** This includes the conversations
  from before this release. The export leaves out the model's reasoning.
- **On import, a change that the assistant proposed and that waited for you arrives expired.** Ask
  the assistant again.
- **The operations list masks a run's output summary in the same way.** This is true for the run of
  a script and for the run of a flow.
- **Masking does not find every form of a value:**
  - A value split over two log lines is not masked.
  - A value in another encoding, such as UTF-16, is not masked.
  - If a secret is also a common word, such as `postgres`, that word is masked in all text.
  - After you change a secret, its old value is no longer masked in output that was kept before the
    change.
  - A value longer than 16 KB is masked whole and line by line, but not in base64 or hex. A part of
    it that is not a whole line is not masked, such as a part of one long line.
