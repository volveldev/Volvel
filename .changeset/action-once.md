---
"@volvel/sdk": minor
---

### For tenant developers

- **A form that is sent again after a dropped connection makes one row.** An app now sends a key with each action. When no answer came and the person sends the same form again, Volvel finds the first row and does not make another. A script or a flow of the action starts once too. If the first attempt saved the row and could not start the flow, the second attempt starts it. If the second attempt did nothing new, the app says when the row was added. If the person wants another one, they send the form again. This is for a person who is signed in.
- **An app no longer says that nothing was changed when it does not know.** After a dropped connection an action said "Failed to fetch". It now says "The server could not be reached, so Volvel does not know if this was done. Check before you try again." If the person changes the form and sends it, the app says that the earlier attempt may have been saved too.
- **A person who approves a request a second time reads that it is approved.** The app refused the second press with their own name in the message. Their first decision is kept, with its comment.
- **`POST /page-actions` takes an `idempotencyKey`.** It is a version 7 UUID in small letters. The answer has `firstDoneAt`, the time when the first request did the action, only when the repeat did nothing new. See "Start a run safely twice" for the limits.
- **A step after a delete has the values of the deleted record.** Before, an action that deleted its record and then started a flow gave the flow an empty value. An action that deleted its record and then created another row could not copy a value to it.
