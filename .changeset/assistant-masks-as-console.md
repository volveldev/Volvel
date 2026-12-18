---
"@volvel/sdk": minor
---

### For tenant developers

- **The assistant masks a secret's value wherever the console does.** The console and the
  assistant now mask in the same way. They mask each value of eight characters or more that the
  workspace holds: its secrets, connection credentials and data source passwords. They mask it in
  every run, step, flow run and log line. A script that did not ask for the secret can get the
  value from a step before it and pass it on: the value is masked there too. It is also masked in
  a URL, in base64, in hex, in upper case and in JSON inside JSON.
- **The assistant masks a tool's answer by the values of the workspace that the tool read.** It
  does this before it sends the answer to the model provider and before it keeps the answer. It
  also masks what the model writes, by the values of each workspace that a tool read in the
  conversation. You see it masked, and it is kept masked. If you can no longer read a workspace,
  what was masked stays masked. In a conversation from before this release, the messages from
  before this release are masked by the values of every workspace in the tenant.
- **A secret that is a JSON object is masked by its fields too.** An example is the key file of
  a Google Cloud service account. Each text field of 8 characters or more is masked where it
  stands, and each line of 32 characters or more in a field. The fields that are the same in all
  key files, such as `type` and `token_uri`, are not masked. A different field that is also a
  common word or address is masked in all text.
- **If the secret values cannot be read, nothing is shown in clear.** The values of the
  last read mask the text, while the secrets stay the same as at that read. If they changed, the
  request fails with the code `busy`. Try again after some seconds. If the assistant did a change
  but cannot show its answer, it says that the change was done.
- **The settings of a connection, a connection group member or a data source have a limit.**
  Settings with more than 32 levels, or with more than 10,000 values, are refused with a 400.
- **What you type is yours.** The assistant shows it to you as you typed it, and sends it to the
  model provider as you typed it.
- **The assistant does not write a mask over a value.** The assistant refuses a change that puts
  `[redacted]` in place of a value that it was shown masked, and it says why. Change that part in
  the editor. If the input of a change held a value that the assistant masked, Do it does not do
  the change. The text `[redacted]` that you or the model wrote is done as it is.
- **A tenant export masks the conversations with the assistant.** This includes conversations
  from before this release. The export does not include the model's reasoning. When you import
  the tenant, a change that the assistant proposed and that waits for you arrives expired. Ask
  the assistant again.
- **The operations list masks a run's output summary in the same way.** This is true for the run
  of a script and for the run of a flow.
- **What masking does not do.** A value split over two log lines is not masked. A value in
  another encoding, such as UTF-16, is not masked. If a secret is also a common word, such as
  `postgres`, that word is masked in all text. When you change a secret, its old value is no
  longer masked in output that was kept before the change. A value longer than 16 KB is masked
  where it stands and by its lines, but not in base64 or hex. A part of it that is not a whole
  line is not masked. For example, a part of a long value on one line is not masked.
