---
"@volvel/sdk": patch
---

### For tenant developers

- **Several changes in one reply are decided in order, and the cards say so.** When the assistant proposes more than one change at once, only the first card has **Do it** and **Don't** (or **Apply**, or a question's answers). Each card after it says "After the one above." until the one before it is decided, and then the focus moves to its buttons. A screen reader hears the reason on the inactive buttons.
- **A refused press no longer locks the chat.** Before, pressing a later card first was refused and left that card saying "Refused" with no buttons, so the changes could only be set aside by writing again. Now a refusal of any kind is said on its card, and the other cards and the message box stay as they were. A card refused while it still waits, for example because you no longer have the permission, keeps **Don't**: declining it lets the next card be decided. Under the message box, "Writing again sets the waiting changes aside." says what sending does while changes wait.
- **API:** deciding a change before an earlier one of the same reply answers 409 with the code `not_in_order`, where it answered `conflict`.
