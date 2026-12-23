---
"@volvel/sdk": patch
---

### For tenant developers

- **A header that a flow cannot set stays in the flow editor after a reload.** Before, the row was
  gone, and nothing said why. Now the draft keeps the row, with the reason next to it. The
  flow's problems list it too, until you change it or remove it.
- **The list of header names shows which names the step already has.** They are gray, and you cannot
  select one twice.
- **The sentence at the top of a flow step separates the parts of an object.** It reads
  "ok: true, id: trigger · id". Before, the names and the values ran together.
- **The flow editor says what a test does.** A test runs the steps for real, so they can change data
  and send messages. It does not deploy the flow. The test panel says this before you start a test,
  and the banner says it during the test.
- **The question before you run a flow or a script again names its path in the version that runs.**
  If the flow or the script was moved after the run, the question also says the path it had then.
