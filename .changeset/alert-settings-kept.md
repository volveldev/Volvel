---
"@volvel/sdk": patch
---

### For operators

- **A save on the Alerts page keeps the choice that the page did not read.** If the read of the
  alert settings failed, the page showed **None** for the script and for the connection. If you then
  chose one and saved, the other one was removed, and its alerts stopped. The page now shows no
  choices until it knows the stored ones. If the read fails, select **Try again**.
- **A secret of several lines also keeps its line breaks when you paste it from a phone's keyboard.**
  The clipboard of an Android keyboard hands its text over as if it was typed, so the console put a
  private key on one line. The field now keeps the lines, as it does for any other paste.
